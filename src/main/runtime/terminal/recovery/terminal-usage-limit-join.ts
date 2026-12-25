import { deriveAccountQuotaDemand } from '../../../../shared/agent-accounts/next-account-in-order'
import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'
import type { PaneRestartWorker } from '../lifecycle/pane-restart-worker'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import { UNNAMED_LOGIN } from '../../../antigravity/agy-login-key'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { canActOnTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider,
  AutomaticSwitchStop,
  AutomaticSwitchTerminalAdapter
} from '../../../providers/accounts/automatic-switch-adapter'
import { externalStop } from '../../../providers/accounts/automatic-switch-adapter'
import * as stay from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-switch-reason'
import {
  isTerminalAccountSpent,
  isTerminalPaneCurrent,
  terminalCut,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  runTerminalSwitch,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'

export type InFlightTerminalSwitch = {
  account: string | null
  group?: string
  spentHost: boolean
  promise: Promise<AutomaticAccountSwitchResult | undefined>
}

type SwitchArgs = Parameters<typeof runTerminalSwitch>[0]

const isKnownHost = (agy: boolean, host: string | null) =>
  !agy || (!!host && host !== UNNAMED_LOGIN && !host.startsWith('auth:'))

const stripOnward = (
  res: AutomaticAccountSwitchResult | undefined
): AutomaticAccountSwitchResult | undefined =>
  !res
    ? res
    : 'reasons' in res
      ? {
          ...res,
          reasons: res.reasons.map((r) => ({
            ...r,
            hop: undefined,
            cut: { ...r.cut, onward: undefined }
          }))
        }
      : { ...res, onward: undefined, hop: undefined }

async function joinOrRunTerminalSwitch(
  args: Omit<SwitchArgs, 'hostLaunchHome' | 'sourceProof'> & {
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    resetAt: number
    originalId: string
    originalCut: AutomaticAccountSwitchCut['cut']
    recordOffHost: () => boolean
    ackFollow: () => boolean
    deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now' | 'hostLaunchHome'>
    deadline: number
  }
) {
  const { inFlightMap, adapter, pane, account, limit, resetAt, onward, deps, isCurrent, deadline } =
    args
  const { provider } = adapter
  const terminal = adapter.terminal!
  const agy = provider === 'antigravity'
  const shared = agy ? undefined : inFlightMap
  const spent = (id: string | null, now: number) =>
    isTerminalAccountSpent(adapter, id, deps.readCooldowns(provider, now), now, limit.group)
  const needsSwitch = (now: number) =>
    limit.cause === 'prediction-denied' ||
    onward !== undefined ||
    resetAt > now ||
    spent(account, now)
  const scopeOf = (g?: string) =>
    provider === 'claude' ? deriveAccountQuotaDemand({ provider, model: g }).scope : g
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = deps.now()
    const host = terminal.hostAccount()
    const spentHost =
      host !== account &&
      terminal.resumes &&
      !pane.cannotFollow &&
      (!agy || !!account) &&
      isKnownHost(agy, host) &&
      (spent(host, now) || adapter.targetHold?.(host, limit.group, now) !== undefined)
    if (!spentHost && (host !== account || !needsSwitch(now))) {
      return { ok: true as const, value: undefined }
    }
    const inFlight = shared?.get(provider)
    if (inFlight) {
      const joined = await awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (
        !joined.ok ||
        (inFlight.account === host &&
          joined.value !== undefined &&
          (!('reasons' in joined.value) ||
            (scopeOf(inFlight.group) === scopeOf(limit.group) &&
              (spentHost || !inFlight.spentHost))))
      ) {
        return joined.ok ? { ...joined, switchedFrom: inFlight.account } : joined
      }
      continue
    }
    let active = isCurrent()
    if (!active) {
      return { ok: false as const }
    }
    if (spentHost) {
      args.recordOffHost()
      if (agy && !args.ackFollow()) {
        return { ok: true as const, value: undefined }
      }
    }
    const legacy = { account: host, sourceProof: { kind: 'legacy' as const } }
    const switchInput = !spentHost
      ? {}
      : agy
        ? {
            ...legacy,
            adapter: onward
              ? adapter
              : { ...adapter, switch: (req) => adapter.switch(req).then(stripOnward) },
            onward: {
              originalId: args.originalId,
              originalCut: args.originalCut,
              signedOutAt: now,
              cause: 'quota' as const
            },
            onwardAccount: host!
          }
        : { ...legacy, onward: undefined, onwardAccount: undefined }
    const promise = runTerminalSwitch({
      ...args,
      ...switchInput,
      hostLaunchHome: deps.hostLaunchHome,
      isCurrent: () => active && isCurrent()
    })
    shared?.set(provider, { account: host, group: limit.group, spentHost, promise })
    const release = () => {
      if (shared?.get(provider)?.promise === promise) {
        shared.delete(provider)
      }
    }
    void promise.then(release, release)
    const result = await awaitWithinDeadline(promise, deadline, deps.now)
    active = false
    if (spentHost && result.ok && result.value === undefined) {
      continue
    }
    return result.ok ? { ...result, switchedFrom: host } : result
  }
  return { ok: true as const, value: undefined }
}

export const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

export async function continueLimitedTerminal(
  args: Omit<SwitchArgs, 'hostLaunchHome' | 'onward' | 'sourceProof'> & {
    dispatchId?: string | null
    worker?: PaneRestartWorker
    onward: ActiveTerminalOnward | null
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    pendingOnwardByPane: Map<string, PendingTerminalOnward>
    terminal: AutomaticSwitchTerminalAdapter
    agy: boolean
    deps: TerminalUsageLimitDeps
    now: number
    deadline: number
    stateStartedAt: () => number
    canContinue: () => boolean
  }
): Promise<TerminalLimitSwitchOutcome> {
  const {
    adapter,
    terminal,
    agy,
    pane,
    paneKey,
    account,
    limit,
    turnEndedAt,
    onward,
    now,
    deadline,
    isCurrent,
    canContinue,
    deps
  } = args
  const prediction = limit.cause === 'prediction-denied'
  const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
  const fresh = canActOnTerminalLimit(adapter, account, limit, turnEndedAt, resetAt, now, deps)
  if (!onward && !fresh) {
    return UNMOVED
  }
  let recorded = false
  const recordOffHost = () =>
    (recorded ||=
      (!onward || onward.cause === 'quota') &&
      terminal.hostAccount() !== account &&
      isCurrent() &&
      noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, deps.now()))
  recordOffHost()
  const originalCut = onward?.originalCut ?? terminalCut(turnEndedAt, limit)
  const originalId = onward?.originalId ?? `terminal:${paneKey}`
  const root = automaticSwitchCutIdentity(originalId, originalCut)
  let requireRoot = !!onward
  const ackFollow = () => {
    const accepted =
      !!account &&
      (adapter.followHostMove?.(root, account, originalCut.turnEndedAt, requireRoot, true) ??
        terminal.hostAccount() !== account)
    // A retry must not reinsert an evicted stop and displace another pending terminal.
    requireRoot ||= accepted
    return accepted
  }
  const denied = prediction || onward?.cause === 'quota'
  let stopped: string | undefined
  // Why the pane stayed, for a waiting coordinator; a pane that already says why keeps its words.
  const refused = (outcome = UNMOVED, failed = false): TerminalLimitSwitchOutcome => {
    if (outcome.outcome !== 'unmoved' || outcome.reasonText || denied || onward) {
      return outcome
    }
    const reason = failed ? 'failed' : stay.shownUsageLimitSwitchReason(stopped, account)
    const reasonText = reason && stay.usageLimitSwitchReasonSentence(reason)
    return reasonText ? { ...outcome, reasonText } : outcome
  }
  const stop = (reason: AutomaticSwitchStop): undefined => {
    stopped ??= typeof reason === 'string' ? reason : externalStop(reason.external, originalId)
  }
  const switched = await joinOrRunTerminalSwitch({
    ...args,
    adapter: { ...adapter, switch: (req) => adapter.switch({ ...req, stop }) },
    resetAt,
    onward: onward ?? undefined,
    originalId,
    originalCut,
    recordOffHost,
    ackFollow
  })
  if (args.worker?.dispatchId !== args.dispatchId) {
    return UNMOVED
  }
  if (!switched.ok) {
    // The deadline ends the switch, but the original pane and task can still receive its failure.
    const current =
      canContinue() &&
      isTerminalPaneCurrent(deps, isAgentPaneIdlePhase, terminal, pane, args.stateStartedAt()) &&
      (deps.paneMover().paneRestartDispatchId?.(paneKey) ?? null) === (args.dispatchId ?? null)
    return current ? refused(UNMOVED, true) : UNMOVED
  }
  if (!isCurrent()) {
    return UNMOVED
  }
  const reason = terminalSwitchReasonOutcome(switched.value, denied)
  const freshLimit = recordOffHost()
  if (
    reason &&
    (!freshLimit ||
      ('switchedFrom' in switched && terminal.hostAccount() === switched.switchedFrom))
  ) {
    return reason
  }
  if (agy && !ackFollow()) {
    return refused()
  }
  const outcome = await moveLimitedTerminalPane({
    adapter,
    pane,
    account,
    limit,
    mover: deps.paneMover(),
    worker: args.worker,
    deps,
    deadline,
    isCurrent,
    canContinue
  })
  maybeRememberTerminalOnward(
    args.pendingOnwardByPane,
    paneKey,
    adapter.provider,
    terminal,
    pane.pty,
    account,
    originalCut,
    outcome,
    deps.readHookRow(paneKey)?.stateStartedAt,
    args.stateStartedAt(),
    originalId
  )
  trackTerminalSwitchContinued(adapter.provider, switched.value, outcome, deps.now() - turnEndedAt)
  return refused(outcome)
}
