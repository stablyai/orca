import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  finishJoinedWslRelay,
  installWslRelayGuestFromHome,
  maybeRerunWslRelayGuestInstall,
  reportWslHookInstallOnce
} from './wsl-hook-relay-guest-install'
import * as wslPolytoken from './wsl-polytoken-launch'
import { buildWslRelaySpawnEnv, launchWslRelayWithInstall } from './wsl-hook-relay-launch'
import {
  defaultWslHookRelayDeps,
  isWslHookRelayAllowed,
  FAILURE_COOLDOWN_BASE_MS,
  NO_NODE_COOLDOWN_MS,
  REINSTALL_ONE_SHOT_DELAY_MS,
  RUNNING_TEARDOWN_COOLDOWN_MS,
  STABLE_UPTIME_MS,
  type WslHookRelayManagerDeps
} from './wsl-hook-relay-deps'
import { wireWslRelayLink } from './wsl-hook-relay-link'
import type { WslRelayRecovery } from './wsl-hook-relay-recovery'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'
import { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import type { MultiplexerTransport } from '../../ssh/protocol/ssh-multiplexer-transport-writer'
import { AGENT_HOOK_REQUEST_REPLAY_METHOD } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { sanitizeWslHookInstanceKey } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  recordManagedWslCodexHome,
  wslRuntimeHomePathsEqual
} from '../../codex/configuration/homes/managed-wsl-codex-home-registry'
import {
  createWslRelayRecoveryForManager,
  markWslRelayFailed,
  resolveWslDefaultDistro,
  resumeWslStoppedRelays,
  type StoppedWslRelay
} from './wsl-hook-relay-state-machine'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import { createWslRelayIdleStopForManager, type WslRelayIdleStop } from './wsl-hook-relay-idle-stop'
import type { WslHookInstallProps } from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'
export class WslHookRelayManager {
  private deps: WslHookRelayManagerDeps
  private recovery: WslRelayRecovery
  private idle: WslRelayIdleStop
  private states = new Map<string, WslRelayDistroState>()
  /** By state key, until `ensureInternal` creates the distro's next relay from it. */
  private stoppedByHooksOff = new Map<string, StoppedWslRelay>()
  private reportedHookDistros = new Set<string>()
  private defaultDistro: string | null = null
  private disposed = false
  private warnedBundleMissing = false
  constructor(deps: Partial<WslHookRelayManagerDeps> = {}) {
    this.deps = { ...defaultWslHookRelayDeps, ...deps }
    const owner = { deps: () => this.deps, states: this.states, isDisposed: () => this.disposed }
    this.recovery = createWslRelayRecoveryForManager({
      ...owner,
      ensure: (...args) => this.ensureForDistro(...args)
    })
    this.idle = createWslRelayIdleStopForManager({ ...owner, recovery: this.recovery })
  }
  setManagedHookSettingsResolver(resolve: WslHookRelayManagerDeps['managedHookSettings']): void {
    this.deps.managedHookSettings = resolve
  }
  async ensureForDistro(
    distro: string | null,
    codexHomePath?: string | null,
    launchKind?: 'pi' | 'omp' | wslPolytoken.WslPolytokenLaunch
  ): Promise<void> {
    if (this.disposed || !isWslHookRelayAllowed(this.deps)) {
      return
    }
    await this.ensureInternal(
      distro,
      codexHomePath ?? undefined,
      typeof launchKind === 'object' ? undefined : launchKind
    )
      .then((state) => wslPolytoken.prepareRunningWslPolytokenLaunch(this.deps, state, launchKind))
      .catch((err) => {
        this.deps.warn(`[agent-hooks] WSL hook relay ensure failed: ${errorMessage(err)}`)
      })
  }
  private stateFor(distro: string | null): WslRelayDistroState | undefined {
    return this.states.get(wslHookRelayStateKey(distro ?? this.defaultDistro ?? ''))
  }
  getGuestEndpointFilePath(distro: string | null): string | null {
    const state = this.stateFor(distro)
    return state?.connectedAt ? (state.guestEndpointFilePath ?? null) : null
  }
  getClaudeAgentView(distro: string | null): { pluginDir: string; configDir: string } | null {
    const state = this.stateFor(distro)
    return state?.claudeAgentViewDir && state.claudeConfigDir
      ? { pluginDir: state.claudeAgentViewDir, configDir: state.claudeConfigDir }
      : null
  }
  getOpenCodeOverlayDir(
    distro: string | null,
    agent: 'opencode' | 'opencode2' = 'opencode'
  ): string | null {
    const state = this.stateFor(distro)
    return agent === 'opencode2'
      ? (state?.opencode2OverlayDir ?? null)
      : (state?.opencodeOverlayDir ?? null)
  }
  getGuestAgentPath(distro: string | null, kind: 'pi' | 'omp'): string | null {
    const state = this.stateFor(distro)
    return kind === 'pi' ? (state?.piAgentDir ?? null) : (state?.ompStatusExtension ?? null)
  }
  /** Nonpermanent disposal allows relays to restart when hooks are re-enabled. */
  disposeAll({ permanent = true }: { permanent?: boolean } = {}): void {
    this.disposed ||= permanent
    this.idle.dispose(permanent)
    for (const state of this.states.values()) {
      this.recovery.clearTimers(state)
      state.mux?.dispose()
      state.child?.kill()
      if (!permanent) {
        const key = wslHookRelayStateKey(state.distro)
        // An entry still here is newer than a state seeded from an older relay's setup.
        const codexHomePath = this.stoppedByHooksOff.get(key)?.codexHomePath ?? state.codexHomePath
        this.stoppedByHooksOff.set(key, { distro: state.distro, codexHomePath })
      }
    }
    this.states.clear()
  }
  /** Resume only running distros: wsl -d would boot one the user shut down. */
  resumeStoppedRelays(): void {
    const { isDistroRunning, deferUntilRunning } = this.deps
    const isAllowed = () => !this.disposed && isWslHookRelayAllowed(this.deps)
    resumeWslStoppedRelays(
      this.stoppedByHooksOff,
      { isDistroRunning, deferUntilRunning, isAllowed },
      (distro) => void this.ensureForDistro(distro)
    )
  }
  private async ensureInternal(
    requestedDistro: string | null,
    requestedCodexHomePath?: string,
    launchKind?: 'pi' | 'omp'
  ): Promise<WslRelayDistroState | undefined> {
    const distro = requestedDistro ?? (await this.resolveDefaultDistro())
    if (!distro || this.disposed) {
      return
    }
    // Before the state check, so concurrent ensures still join one start. A passive restore's env
    // prep ensures the relay before its hold (#35813): its wsl.exe must not start the distro.
    const blocked = await this.deps.blockedForExec(distro)
    const key = wslHookRelayStateKey(distro)
    // Read after the wait: hooks may have gone off meanwhile and saved an older home.
    const stopped = this.stoppedByHooksOff.get(key)
    if (stopped && requestedCodexHomePath) {
      stopped.codexHomePath = requestedCodexHomePath
    }
    if (blocked || this.disposed) {
      return
    }
    this.idle.restoreParked(distro)
    const existing = this.states.get(key)
    if (requestedCodexHomePath) {
      recordManagedWslCodexHome(distro, requestedCodexHomePath)
    }
    if (existing) {
      if (launchKind && !existing.launchKinds.has(launchKind)) {
        existing.launchKinds.add(launchKind)
        existing.lastInstallAt = 0
      }
      if (
        requestedCodexHomePath &&
        !wslRuntimeHomePathsEqual(existing.codexHomePath, requestedCodexHomePath)
      ) {
        existing.codexHomePath = requestedCodexHomePath
        existing.lastInstallAt = 0
      }
      if (existing.phase === 'running') {
        await maybeRerunWslRelayGuestInstall(this.deps, existing, (o) => this.reportHook(distro, o))
        return existing
      }
      if (existing.phase !== 'failed' || Date.now() < existing.cooldownUntil) {
        await existing.startup
        return finishJoinedWslRelay(this.deps, existing, this.states.get(key) === existing, (o) =>
          this.reportHook(distro, o)
        )
      }
    }
    const coords = this.deps.hookCoordsEnv()
    const port = Number(coords.ORCA_AGENT_HOOK_PORT ?? '')
    if (!Number.isInteger(port) || port <= 0 || !coords.ORCA_AGENT_HOOK_TOKEN) {
      return
    }
    const bundle = this.deps.resolveBundle()
    if (!bundle) {
      if (!this.warnedBundleMissing) {
        this.warnedBundleMissing = true
        this.deps.warn('[agent-hooks] WSL hook relay bundle not found; run build:wsl-guest')
      }
      this.reportHook(distro, 'bundle_missing')
      return
    }
    const instanceKey =
      sanitizeWslHookInstanceKey(this.deps.instanceKey() ?? undefined) ?? `port${port}`
    if (existing) {
      this.recovery.clearTimers(existing)
    }
    const state: WslRelayDistroState = {
      distro,
      phase: 'starting',
      failures: existing?.failures ?? 0,
      claudeAgentViewDir: existing?.claudeAgentViewDir,
      claudeConfigDir: existing?.claudeConfigDir,
      opencodeOverlayDir: existing?.opencodeOverlayDir,
      opencode2OverlayDir: existing?.opencode2OverlayDir,
      piAgentDir: existing?.piAgentDir,
      ompStatusExtension: existing?.ompStatusExtension,
      launchKinds: new Set(existing?.launchKinds ?? (launchKind ? [launchKind] : [])),
      codexHomePath: requestedCodexHomePath ?? stopped?.codexHomePath ?? existing?.codexHomePath,
      cooldownUntil: 0
    }
    this.states.set(key, state)
    this.stoppedByHooksOff.delete(key)
    const env = buildWslRelaySpawnEnv(coords, bundle.version, instanceKey)
    state.startup = launchWslRelayWithInstall({
      distro: state.distro,
      env,
      bundleJsPath: bundle.jsPath,
      version: bundle.version,
      io: this.deps,
      isDisposed: () => this.disposed || this.states.get(key) !== state,
      isBlocked: async () => Boolean(await this.deps.blockedForExec(distro, { fresh: true })),
      onChild: (child) => {
        state.child = child
      },
      onNoNode: () =>
        this.markFailed(
          state,
          `no node >= 18 found in distro '${state.distro}'; agent hooks stay degraded there`,
          NO_NODE_COOLDOWN_MS,
          'no_node'
        ),
      onFailure: (m) => this.markFailed(state, m, FAILURE_COOLDOWN_BASE_MS, 'relay_start'),
      connect: (transport, child) => this.connect(state, transport, child, instanceKey)
    }).catch((err) => {
      const reason =
        this.disposed || state.phase === 'running'
          ? undefined
          : state.mux
            ? 'connection_lost'
            : 'relay_start'
      state.child?.kill()
      state.mux?.dispose()
      if (state.phase !== 'failed') {
        this.markFailed(state, errorMessage(err), FAILURE_COOLDOWN_BASE_MS, reason)
      }
    })
    await state.startup
    return state
  }
  private async connect(
    state: WslRelayDistroState,
    transport: MultiplexerTransport,
    child: ChildProcessWithoutNullStreams,
    instanceKey: string
  ): Promise<void> {
    const mux = new SshChannelMultiplexer(transport)
    state.mux = mux
    wireWslRelayLink({
      requestHandlers: this.deps,
      mux,
      child,
      distro: state.distro,
      ingest: this.idle.noteTraffic(
        state,
        wslPolytoken.guardWslPolytokenIngest(this.deps, state, this.deps.ingest)
      ),
      beginSession: this.deps.beginRelaySession,
      receiveClaudeAgentView: (body) =>
        isWslHookRelayAllowed(this.deps) ? (this.deps.receiveClaudeAgentView?.(body) ?? {}) : {},
      warn: this.deps.warn,
      onDead: (reason) => {
        if (this.disposed || state.mux !== mux) {
          return
        }
        state.mux = undefined
        const wasRunning = state.phase === 'running'
        if (
          wasRunning &&
          state.connectedAt !== undefined &&
          Date.now() - state.connectedAt >= STABLE_UPTIME_MS
        ) {
          state.failures = 0
        }
        this.markFailed(
          state,
          `relay link for '${state.distro}' ${reason}; scheduling restart`,
          wasRunning ? RUNNING_TEARDOWN_COOLDOWN_MS : FAILURE_COOLDOWN_BASE_MS,
          wasRunning ? undefined : 'connection_lost'
        )
      }
    })
    const report = (o: WslHookInstallProps) => this.reportHook(state.distro, o)
    await installWslRelayGuestFromHome(this.deps, state, mux, instanceKey, report)
    if (state.phase === 'failed' || state.mux !== mux) {
      return
    }
    state.phase = 'running'
    state.connectedAt = Date.now()
    this.idle.update(state)
    this.recovery.scheduleOneShotReinstall(state, REINSTALL_ONE_SHOT_DELAY_MS, () => {
      void maybeRerunWslRelayGuestInstall(this.deps, state, report)
    })
    void mux.request(AGENT_HOOK_REQUEST_REPLAY_METHOD).catch(() => {})
  }
  private reportHook(d: string, o?: WslHookInstallProps | WslHookInstallProps['reason']): void {
    reportWslHookInstallOnce(this.reportedHookDistros, d, o, this.deps.reportHookInstall)
  }
  /** Keep retrying failed relaunches while distro-running checks prevent unwanted VM starts. */
  private markFailed(
    state: WslRelayDistroState,
    message: string,
    cooldownBaseMs: number,
    reason?: WslHookInstallProps['reason']
  ): void {
    this.reportHook(state.distro, reason)
    markWslRelayFailed(state, message, { cooldownBaseMs }, this.deps, this.recovery)
  }
  private async resolveDefaultDistro(): Promise<string | null> {
    // Fresh each ensure (the source is cached): a user act's pinned default must win over an older one.
    const distro = await resolveWslDefaultDistro(null, this.deps.listDistros)
    this.defaultDistro = distro
    return distro
  }
}
export const wslHookRelayManager = new WslHookRelayManager()
