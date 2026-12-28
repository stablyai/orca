import { translateAutomaticSwitchText as translate } from '../../../providers/accounts/automatic-switch-reason'
import { deriveAccountQuotaDemand } from '../../../../shared/agent-accounts/next-account-in-order'
import type { PaneRestartWorker } from '../lifecycle/pane-restart-worker'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import { UNNAMED_LOGIN } from '../../../antigravity/login/agy-login-key'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { canActOnTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  isTerminalAccountSpent,
  terminalCut,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { moveLimitedTerminalPane, runTerminalSwitch } from './terminal-usage-limit-onward'
import type { ActiveTerminalOnward, PendingTerminalOnward } from './terminal-outcome-tracking'

export type InFlightTerminalSwitch = {
  account: string | null
  group?: string
  startedAt: number
  excluded?: Set<string | null>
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
      if (!joined.ok) {
        return joined
      }
      const { value } = joined
      if (!value || inFlight.account !== host) {
        continue
      }
      if ('reasons' in value) {
        if (
          scopeOf(inFlight.group) !== scopeOf(limit.group) ||
          (!spentHost && inFlight.spentHost)
        ) {
          continue
        }
        const { excluded } = inFlight
        const standing = adapter.standing
        if (excluded?.size && standing) {
          const mine = limit.refused?.length && standing(limit.refused, inFlight.startedAt)
          if (!mine || !excluded.isSubsetOf(mine)) {
            // Waiting for another message's exclusions doesn't consume our retry.
            attempt--
            continue
          }
        }
      }
      return { ...joined, switchedFrom: inFlight.account }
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
              : {
                  ...adapter,
                  switch: (req: Parameters<typeof adapter.switch>[0]) =>
                    adapter.switch(req).then(stripOnward)
                },
            onward: {
              originalId: args.originalId,
              originalCut: args.originalCut,
              signedOutAt: now,
              cause: 'quota' as const
            },
            onwardAccount: host!
          }
        : { ...legacy, onward: undefined, onwardAccount: undefined }
    const excluded = limit.refused?.length ? adapter.standing?.(limit.refused, now) : undefined
    const promise = runTerminalSwitch({
      ...args,
      ...switchInput,
      hostLaunchHome: deps.hostLaunchHome,
      isCurrent: () => active && isCurrent()
    })
    const { group } = limit
    shared?.set(provider, { startedAt: now, account: host, group, spentHost, promise, excluded })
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
    atRest: () => boolean
    alert: { alertReason?: string }
    canContinue: () => boolean
  }
): Promise<TerminalLimitSwitchOutcome> {
  const {
    adapter,
    terminal,
    agy,
    paneKey,
    account,
    limit,
    turnEndedAt,
    onward,
    now,
    isCurrent,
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
  if (!agy && !onward) {
    const { refused = [], ...failure } = limit
    originalCut.refused = [{ ...failure, id: account, turnEndedAt }, ...refused]
  }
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
  const switched = await joinOrRunTerminalSwitch({
    ...args,
    resetAt,
    onward: onward ?? undefined,
    originalId,
    originalCut,
    recordOffHost,
    ackFollow
  })
  if (!switched.ok || !isCurrent() || args.worker?.dispatchId !== args.dispatchId) {
    return UNMOVED
  }
  const denied = prediction || onward?.cause === 'quota'
  const reason = terminalSwitchReasonOutcome(switched.value, adapter, denied)
  const freshLimit = recordOffHost()
  if (
    reason &&
    (!freshLimit ||
      ('switchedFrom' in switched && terminal.hostAccount() === switched.switchedFrom))
  ) {
    const result = switched.value
    if (result && 'reasons' in result && result.reasons[0]?.reason === 'all-cooling-down') {
      args.alert.alertReason = translate(
        'accounts.automaticSwitchReason.allCoolingDownTerminal',
        'All saved {{agent}} accounts are out of usage.',
        { agent: adapter.label }
      )
    }
    return reason
  }
  if (agy && !ackFollow()) {
    return UNMOVED
  }
  const moved = switched.value && !('reasons' in switched.value) ? switched.value : undefined
  const hop = moved?.hop ?? 0
  const outcome = await moveLimitedTerminalPane({
    ...args,
    mover: deps.paneMover(),
    originalCut,
    hop,
    originalId
  })
  if (moved || outcome.outcome === 'moved') {
    trackTerminalSwitchContinued(
      adapter.provider,
      hop,
      outcome.outcome === 'moved' && outcome.continued,
      outcome.reason,
      deps.now() - turnEndedAt,
      adapter.provider === 'codex' ? undefined : args.row.state === 'working'
    )
  }
  if (outcome.outcome === 'moved' && !outcome.continued) {
    const account = translate('settings.linkedAccounts.anotherAccount', 'another account', {})
    const moved = translate(
      'components.native-chat.notices.automaticSwitchMoved',
      'Moved to {{account}}',
      { account }
    )
    const key = 'auto.components.NativeChatResumeFailureGuidance.'
    const message =
      outcome.reason === 'followup_timeout'
        ? translate(`${key}unconfirmedShort`, 'Couldn’t confirm it continued.', {})
        : translate(`${key}fallbackShort`, 'Couldn’t resume.', {})
    args.alert.alertReason = `${moved} · ${message}`
  }
  const { reason: _telemetry, ...result } = outcome
  return result
}
