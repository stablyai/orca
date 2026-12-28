import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { wslHookLaunchRevision } from '../installation/agent-hook-launch-state'
import {
  installWslRelayGuestFromHome,
  installWslHooksForLaunch,
  reportWslHookInstallOnce
} from './wsl-hook-relay-guest-install'
import { buildWslRelaySpawnEnv, launchWslRelayWithInstall } from './wsl-hook-relay-launch'
import {
  defaultWslHookRelayDeps,
  isWslHookRelayAllowed,
  FAILURE_COOLDOWN_BASE_MS,
  NO_NODE_COOLDOWN_MS,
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
  clearManagedWslCodexHomes,
  recordManagedWslCodexHome
} from '../../codex/configuration/homes/managed-wsl-codex-home-registry'
import {
  createWslRelayRecoveryForManager,
  markWslRelayFailed,
  resolveWslDefaultDistro,
  resumeWslStoppedRelays
} from './wsl-hook-relay-state-machine'
import {
  deferWslHookLaunch,
  forgetWslHookLaunch,
  isCurrentWslHookLaunch,
  type WslRelayDistroState,
  type WslHookLaunch
} from './wsl-hook-relay-state'
import { createWslRelayIdleStopForManager, type WslRelayIdleStop } from './wsl-hook-relay-idle-stop'
import type { WslHookInstallProps } from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'
export class WslHookRelayManager {
  private deps: WslHookRelayManagerDeps
  private recovery: WslRelayRecovery
  private idle: WslRelayIdleStop
  private states = new Map<string, WslRelayDistroState>()
  private stoppedByHooksOff = new Set<string>()
  private reportedHookDistros = new Set<string>()
  private defaultDistro: string | null = null
  private disposed = false
  private generation = 0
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
    launch?: Omit<WslHookLaunch, 'revision'>
  ): Promise<void> {
    if (this.disposed || !isWslHookRelayAllowed(this.deps)) {
      return
    }
    const request = launch && { ...launch, revision: wslHookLaunchRevision(launch.agent) }
    await this.ensureInternal(distro, request).catch((err) => {
      const detail = errorMessage(err)
      this.deps.warn(`[agent-hooks] WSL hook relay ensure failed: ${detail}`)
    })
  }
  private stateFor(distro: string | null): WslRelayDistroState | undefined {
    return this.states.get(wslHookRelayStateKey(distro ?? this.defaultDistro ?? ''))
  }
  getGuestEndpointFilePath(distro: string | null): string | null {
    return this.stateFor(distro)?.connectedAt
      ? (this.stateFor(distro)?.guestEndpointFilePath ?? null)
      : null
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
    this.generation++
    clearManagedWslCodexHomes()
    this.idle.dispose(permanent)
    for (const state of this.states.values()) {
      this.recovery.clearTimers(state)
      state.mux?.dispose()
      state.child?.kill()
      if (!permanent) {
        this.stoppedByHooksOff.add(state.distro)
      }
    }
    this.states.clear()
  }
  /** Resume only running distros: wsl -d would boot one the user shut down. */
  resumeStoppedRelays(): void {
    resumeWslStoppedRelays(this.stoppedByHooksOff, this.deps.isDistroRunning, (distro) =>
      this.ensureForDistro(distro)
    )
  }
  private async ensureInternal(
    requestedDistro: string | null,
    launch?: WslHookLaunch
  ): Promise<void> {
    const generation = this.generation
    const distro = requestedDistro ?? (await this.resolveDefaultDistro())
    if (!distro || this.generation !== generation) {
      return
    }
    // Before the state check, so concurrent ensures still join one start. A passive restore's env
    // prep ensures the relay before its hold (#35813): its wsl.exe must not start the distro.
    if (
      (await this.deps.blockedForExec(distro)) ||
      this.generation !== generation ||
      (launch && !isCurrentWslHookLaunch(launch))
    ) {
      return
    }
    const key = wslHookRelayStateKey(distro)
    this.idle.restoreParked(distro)
    const existing = this.states.get(key)
    if (launch?.agent === 'codex' && launch.codexHomePath) {
      recordManagedWslCodexHome(distro, launch.codexHomePath)
    }
    if (existing && (existing.phase !== 'failed' || Date.now() < existing.cooldownUntil)) {
      await existing.startup
      if (launch && this.states.get(key) === existing) {
        if (existing.phase === 'running') {
          await this.installForLaunch(existing, launch)
        }
        if (existing.phase === 'failed' && this.states.get(key) === existing) {
          deferWslHookLaunch(existing, launch)
        }
      }
      return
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
      waitingLaunches: existing?.waitingLaunches,
      claudeAgentViewDir: existing?.claudeAgentViewDir,
      claudeConfigDir: existing?.claudeConfigDir,
      opencodeOverlayDir: existing?.opencodeOverlayDir,
      opencode2OverlayDir: existing?.opencode2OverlayDir,
      piAgentDir: existing?.piAgentDir,
      ompStatusExtension: existing?.ompStatusExtension,
      cooldownUntil: 0
    }
    this.states.set(key, state)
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
      connect: (transport, child) => this.connect(state, transport, child, instanceKey, launch)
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
    if (launch && state.phase === 'failed' && this.states.get(key) === state) {
      deferWslHookLaunch(state, launch)
    }
  }
  private installForLaunch(state: WslRelayDistroState, launch: WslHookLaunch): Promise<void> {
    return installWslHooksForLaunch(this.deps, state, launch, (o) =>
      this.reportHook(state.distro, o)
    ).catch((error: unknown) => {
      this.deps.warn(
        `[agent-hooks] WSL hook install for '${state.distro}' failed: ${errorMessage(error)}`
      )
    })
  }
  private async connect(
    state: WslRelayDistroState,
    transport: MultiplexerTransport,
    child: ChildProcessWithoutNullStreams,
    instanceKey: string,
    launch?: WslHookLaunch
  ): Promise<void> {
    const mux = new SshChannelMultiplexer(transport)
    state.mux = mux
    wireWslRelayLink({
      requestHandlers: this.deps,
      mux,
      child,
      distro: state.distro,
      ingest: this.idle.noteTraffic(state, this.deps.ingest),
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
    await installWslRelayGuestFromHome(this.deps, state, mux, instanceKey)
    if (launch) {
      await installWslHooksForLaunch(this.deps, state, launch, (o) =>
        this.reportHook(state.distro, o)
      )
      forgetWslHookLaunch(state, launch)
    }
    for (const waiting of state.waitingLaunches?.values() ?? []) {
      if (state.mux !== mux || mux.isDisposed()) {
        return
      }
      await this.installForLaunch(state, waiting)
      if (state.mux === mux) {
        forgetWslHookLaunch(state, waiting)
      }
    }
    if (state.phase === 'failed' || state.mux !== mux) {
      return
    }
    state.phase = 'running'
    state.connectedAt = Date.now()
    this.idle.update(state)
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
