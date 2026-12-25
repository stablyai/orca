import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { onAgentCliUpdateFinished } from '../../../agent-cli-update/agent-cli-update-events'
import { onManagedRuntimeReleasesChanged } from '../../../node-runtime/managed-runtime-installation'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexErrorInfo } from '../../app-server/codex-structured-thread-facts'
import {
  checkCodexManagedFreshness,
  classifyCodexManagedLaunch,
  CodexCliFreshnessProbeCache,
  codexFreshnessScopeKey,
  parseCodexInitializeVersion,
  VERSION_CACHE_TTL_MS,
  type CodexFreshnessProbeTarget,
  type CodexFreshnessScopeInput
} from './codex-cli-freshness-probes'
import { CodexObservedVersionIndex } from './codex-observed-cli-versions'
import type { readCodexCliVersion } from './codex-cli-installation-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import type {
  CodexSession,
  CodexStructuredLaunch
} from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { watchCodexProgram, type CodexProgramWatch } from './codex-running-program'

const MAX_UPDATE_RECHECK_FAILURES = 2

export type CodexCliFreshnessSnapshot = {
  readonly observedSequenceAtLaunch: number
  readonly updateEpoch: number
}
export type CodexLaunchedCli = CodexFreshnessProbeTarget & {
  readonly resolvedCommand: string
  readonly managed: boolean
  readonly codexAppFallback: boolean
  readonly stamp: string | null
  readonly runningVersion: string | null
  readonly versionBaseline: string | null
  readonly reattached: boolean
  diskKnownAtAttach: boolean
  confirmedOutdated: boolean
  observedSequenceAtLaunch: number
  updateEpoch: number
  retry: { epoch: number; at: number; count: number }
  versionRecheckDue: boolean
  readonly programWatch?: CodexProgramWatch
}

export class CodexCliFreshnessTracker {
  private readonly observed = new CodexObservedVersionIndex()
  private readonly retiredRelays = new BoundedMap<string, string>({ maxEntries: 64 })
  private readonly probes: CodexCliFreshnessProbeCache
  private readonly now: () => number
  private seq = 0
  private epoch = 0

  constructor(options: { now?: () => number; probeVersion?: typeof readCodexCliVersion } = {}) {
    this.now = options.now ?? Date.now
    this.probes = new CodexCliFreshnessProbeCache(this.now, options.probeVersion)
  }
  snapshot = (): CodexCliFreshnessSnapshot => ({
    observedSequenceAtLaunch: ++this.seq,
    updateEpoch: this.epoch
  })
  observeCatalogVersion(input: CodexFreshnessScopeInput, initializeResult: unknown): void {
    const effect = this.observed.observe(input, initializeResult, () => ++this.seq)
    if (effect.kind === 'clear-all') {
      this.probes.clear()
    } else if (effect.kind === 'invalidate-cwd') {
      this.probes.invalidateCwd(effect.scopeKey, effect.cwd)
    }
  }
  noteCliUpdateFinished(): void {
    this.epoch += 1
    this.probes.clear()
  }
  noteManagedRuntimeChanged(): void {
    this.probes.clear()
  }
  noteRelayRetired(sessionId: string, relayId: string | undefined): void {
    if (relayId) {
      this.retiredRelays.set(sessionId, relayId)
    }
  }

  async captureLaunched(
    launch: Pick<
      CodexStructuredLaunch,
      'prefixArgs' | 'cwd' | 'env' | 'envToDelete' | 'codexVersion' | 'customCommand'
    > & { command?: string },
    initializeResult: unknown,
    options: {
      sessionId?: string
      reattached?: boolean
      relayId?: string
      pid?: number
      snapshot?: CodexCliFreshnessSnapshot
    } = {}
  ): Promise<CodexLaunchedCli> {
    const { observedSequenceAtLaunch, updateEpoch } = options.snapshot ?? this.snapshot()
    const command = launch.command ?? ''
    const prefixArgs = launch.prefixArgs ? [...launch.prefixArgs] : []
    const target: CodexFreshnessProbeTarget = {
      scopeKey: codexFreshnessScopeKey({ command, prefixArgs, cwd: launch.cwd }),
      command,
      prefixArgs,
      cwd: launch.cwd,
      env: resolveProviderChildEnv(launch, process.env),
      ...(launch.customCommand ? { customCommand: true } : {})
    }
    const { managedVersion, ...managedMeta } = classifyCodexManagedLaunch(target)
    const stamp = await this.probes.readStamp(target)
    const rawReattached = options.reattached === true
    // Reopen landing back on the exact relay we just tried to retire (unproven shared workload) must not loop.
    const stuckSameRelay =
      rawReattached &&
      !!options.sessionId &&
      !!options.relayId &&
      this.retiredRelays.get(options.sessionId) === options.relayId
    if (options.sessionId && !stuckSameRelay) {
      this.retiredRelays.delete(options.sessionId)
    }
    const reattached = rawReattached && !stuckSameRelay
    const initVer = parseCodexInitializeVersion(initializeResult)
    const diskVer = launch.codexVersion ?? managedVersion
    const runningVersion = rawReattached ? initVer : (initVer ?? diskVer)
    return {
      ...target,
      ...managedMeta,
      stamp,
      runningVersion,
      versionBaseline: runningVersion ?? diskVer,
      diskKnownAtAttach: diskVer !== null,
      reattached,
      confirmedOutdated: reattached && initVer !== null && diskVer !== null && initVer !== diskVer,
      observedSequenceAtLaunch,
      updateEpoch,
      retry: { epoch: updateEpoch, at: 0, count: 0 },
      versionRecheckDue: false,
      programWatch: stuckSameRelay ? undefined : watchCodexProgram(options.pid)
    }
  }

  async isOutdated(l: CodexLaunchedCli): Promise<boolean> {
    if (l.confirmedOutdated) {
      return true
    }
    const confirm = (): true => ((l.confirmedOutdated = true), true)
    const managedStatus = checkCodexManagedFreshness(l)
    if (managedStatus.kind === 'outdated') {
      return confirm()
    }
    let stampUnchanged = false
    if (l.stamp !== null) {
      const currentStamp = await this.probes.readStamp(l)
      if (currentStamp !== null && currentStamp !== l.stamp) {
        return confirm()
      }
      stampUnchanged = currentStamp === l.stamp
    }
    // A launcher can stay the same while an update removes the program it started.
    if (await l.programWatch?.isGone()) {
      return confirm()
    }
    const consumeFailure = (bucket: number): boolean => {
      const now = this.now()
      if (l.retry.epoch !== bucket || now - l.retry.at >= VERSION_CACHE_TTL_MS) {
        l.retry = {
          epoch: bucket,
          at: now,
          count: l.retry.epoch === bucket ? l.retry.count + 1 : 1
        }
      }
      return l.retry.count >= MAX_UPDATE_RECHECK_FAILURES
    }
    const obs = this.observed.actionableFor(l)
    if (obs) {
      // Confirm in the chat's own cwd/env so per-directory shims (mise/asdf) never spuriously restart.
      const currentVer = await this.probes.readVersion(l, this.epoch)
      if (currentVer !== null && currentVer !== l.runningVersion) {
        return confirm()
      }
      if (currentVer !== null || consumeFailure(this.epoch)) {
        l.diskKnownAtAttach = true
        l.observedSequenceAtLaunch = Math.max(l.observedSequenceAtLaunch, obs.sequence)
      }
    }
    const updatePending = this.epoch !== l.updateEpoch
    const recheckDue = l.versionRecheckDue
    if (!updatePending && !recheckDue) {
      return false
    }
    if (recheckDue && l.reattached && l.runningVersion === null) {
      return confirm()
    }
    const epoch = this.epoch
    if (!l.command || l.versionBaseline === null) {
      l.versionRecheckDue = false
      l.updateEpoch = epoch
      return false
    }
    const currentVer =
      managedStatus.kind === 'current-managed' && stampUnchanged && managedStatus.version !== null
        ? managedStatus.version
        : await this.probes.readVersion(l, epoch, recheckDue)
    if (currentVer !== null && currentVer !== l.versionBaseline) {
      return confirm()
    }
    l.versionRecheckDue = false
    if (currentVer !== null) {
      l.updateEpoch = epoch
      l.retry.count = 0
    } else if (updatePending && consumeFailure(epoch)) {
      l.updateEpoch = epoch
    }
    return false
  }
}

const tracker = new CodexCliFreshnessTracker()
let listening = false
function ensureUpdateListeners(): void {
  if (listening) {
    return
  }
  listening = true
  onAgentCliUpdateFinished((a) => {
    if (a === 'codex') {
      tracker.noteCliUpdateFinished()
    }
  })
  onManagedRuntimeReleasesChanged((a, changed) => {
    if (a === 'codex' && changed) {
      tracker.noteManagedRuntimeChanged()
    }
  })
}
export const snapshotCodexCliFreshness = (): CodexCliFreshnessSnapshot => (
  ensureUpdateListeners(),
  tracker.snapshot()
)
export const observeCodexCatalogCliVersion = (
  input: CodexFreshnessScopeInput,
  result: unknown
): void => tracker.observeCatalogVersion(input, result)
export const captureCodexLaunchedCli = (
  launch: Parameters<CodexCliFreshnessTracker['captureLaunched']>[0],
  init: unknown,
  sessionId: string,
  connection: Pick<CodexAppServerConnection, 'relay' | 'pid'>,
  snapshot: CodexCliFreshnessSnapshot
): Promise<CodexLaunchedCli | undefined> => (
  ensureUpdateListeners(),
  tracker
    .captureLaunched(launch, init, {
      sessionId,
      reattached: connection.relay?.reattached === true || connection.relay?.rebuilt === true,
      relayId: connection.relay?.relayId,
      // Only a server owned by one session gets a lookup; shared servers stop when idle.
      pid:
        connection instanceof CodexSharedServerLease || connection.relay?.ownServer === false
          ? undefined
          : connection.pid,
      snapshot
    })
    .catch(() => undefined)
)
export function observeCodexNotificationModelNotFound(
  session: Pick<CodexSession, 'launchedCli'>,
  method: string,
  params: unknown
): void {
  const err =
    method === 'error'
      ? readCodexErrorInfo(params)?.error
      : method === 'turn/completed'
        ? readCodexErrorInfo(readRecord(params).turn)?.error
        : undefined
  if (err === 'modelNotFound' && session.launchedCli) {
    session.launchedCli.versionRecheckDue = true
  }
}
export function codexCliUpgradeRestart(
  sessions: ReadonlyMap<string, CodexSession>
): NonNullable<StructuredAgentSessionAdapter['requiresCliUpgradeRestart']> {
  return async (sessionId, fence, owesWork) => {
    const session = sessions.get(sessionId)
    if (
      !session ||
      session.ended ||
      session.fence !== fence ||
      !session.launchedCli ||
      !(await tracker.isOutdated(session.launchedCli))
    ) {
      return false
    }
    session.connection.markOutdated?.()
    if (await owesWork()) {
      return false
    }
    const settleReplay = session.connection.relay?.settleReplayForOutgrown
    if (settleReplay && !(await settleReplay())) {
      return 'pending'
    }
    tracker.noteRelayRetired(sessionId, session.connection.relay?.relayId)
    return true
  }
}
