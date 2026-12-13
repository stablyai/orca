import { getOptionalEmailAccountInlineLabel } from '../../../shared/agent-accounts/managed-account-display-names'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import {
  readUsageLimitOnwardFailure,
  type HostUsageLimitCut,
  type UsageLimitOnwardFailureReason
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  markAntigravityVaultAccountSignedOut,
  recordHandledSwitchCuts,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchSkip,
  AutomaticSwitchAdapter
} from './automatic-switch-adapter'
import {
  countAutomaticSwitchOutMarkers,
  failedOnwardLaunch,
  isOnwardSwitchCutEligible,
  onwardSwitchMaxHops
} from './automatic-switch-onward'

type HandledCutsPatch = Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>

export function buildOnwardSwitchCut(
  id: string,
  record: AgentSessionRecord,
  cut: HostUsageLimitCut & { turnEndedAt: number },
  cutId: string,
  adapter: AutomaticSwitchAdapter | undefined
): AutomaticAccountSwitchCut | undefined {
  const failure = readUsageLimitOnwardFailure(cut)
  if (!failure) {
    return undefined
  }
  const failedLaunch = failedOnwardLaunch(record, cut)
  const onwardAccountId = adapter?.onwardAccount?.(
    cutId,
    record,
    failedLaunch.accountId,
    failure.hops
  )
  const cutLaunch = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  if (
    !onwardAccountId ||
    (cutLaunch.accountId !== undefined && onwardAccountId === cutLaunch.accountId)
  ) {
    return undefined
  }
  return {
    id,
    record,
    cut,
    home: failedLaunch.home ?? record.accountHome,
    launchedAccountId: onwardAccountId,
    onward: {
      accountId: onwardAccountId,
      signedOutAt: failure.at,
      ...(failure.reason !== 'notSignedIn' ? { reason: failure.reason } : {}),
      ...(failure.hops !== undefined ? { hops: failure.hops } : {})
    }
  }
}

export function onwardSwitchMeta(
  onward: boolean,
  handled: ReadonlySet<string>,
  cuts: readonly AutomaticAccountSwitchCut[],
  cutIdOf: (cut: AutomaticAccountSwitchCut) => string,
  fromLabel: string | undefined,
  stop?: {
    provider: 'claude' | 'codex'
    settings: () => AccountSwitchSettings
    saveState: (patch: HandledCutsPatch) => void
  }
) {
  const reasonOf = (c: AutomaticAccountSwitchCut): UsageLimitOnwardFailureReason =>
    c.onward?.reason ?? 'notSignedIn'
  const hopOf = (c: AutomaticAccountSwitchCut) =>
    countAutomaticSwitchOutMarkers(handled, cutIdOf(c)) + 1
  const onwardFrom = onward ? fromLabel : undefined
  const triggerReason = onward && cuts[0] ? reasonOf(cuts[0]) : undefined
  const triggerHop = onward && cuts[0] ? hopOf(cuts[0]) : undefined
  return {
    signedOutCuts: onward
      ? cuts.filter((c) => reasonOf(c) !== 'modelUnavailable')
      : ([] as AutomaticAccountSwitchCut[]),
    movedMeta: {
      ...(onwardFrom ? { movedFrom: onwardFrom } : {}),
      ...(triggerReason ? { onwardReason: triggerReason } : {}),
      ...(triggerHop !== undefined ? { hop: triggerHop } : {})
    },
    reasonResult: (reason: AutomaticAccountSwitchSkipReason) => {
      if (!onward) {
        return { reasons: cuts.map((cut) => ({ cut, reason })) }
      }
      const stopIds = cuts
        .filter((c) => !(reason === 'all-cooling-down' && reasonOf(c) === 'modelUnavailable'))
        .map((c) => `${cutIdOf(c)}:stop`)
      if (stop && stopIds.length) {
        stop.saveState(recordHandledSwitchCuts(stop.settings(), stop.provider, stopIds))
      }
      return {
        reasons: cuts.map((cut) => ({
          cut,
          reason,
          ...(onwardFrom ? { onwardFrom } : {}),
          onwardReason: reasonOf(cut),
          hop: hopOf(cut)
        }))
      }
    }
  }
}

export function filterManagedSwitchCuts(
  cuts: readonly AutomaticAccountSwitchCut[],
  after: number,
  now: number,
  id: string | null,
  accountCount: number,
  handled: ReadonlySet<string>,
  cutIdOf: (cut: AutomaticAccountSwitchCut) => string,
  cutResetAt: (cut: AutomaticAccountSwitchCut['cut'], now: number) => number,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
): { onward: boolean; pending: AutomaticAccountSwitchCut[] } {
  const eligible = cuts.filter((c) => {
    if (
      c.cut.chain !== 0 ||
      c.cut.turnEndedAt <= after ||
      c.cut.turnEndedAt > now ||
      !isCurrent(c)
    ) {
      return false
    }
    return c.onward
      ? id !== null &&
          c.onward.accountId === id &&
          isOnwardSwitchCutEligible(handled, cutIdOf(c), id, accountCount, c.onward.hops)
      : cutResetAt(c.cut, now) > now &&
          (c.launchedAccountId === undefined || c.launchedAccountId === id) &&
          !handled.has(cutIdOf(c))
  })
  const onward = eligible.some((c) => c.onward !== undefined)
  return { onward, pending: eligible.filter((c) => Boolean(c.onward) === onward) }
}

export async function markManagedOnwardSignedOut(
  provider: 'claude' | 'codex',
  id: string,
  active: { lastAuthenticatedAt: number },
  affected: readonly AutomaticAccountSwitchCut[],
  after: number,
  isCurrent: () => boolean,
  deps: {
    settings: () => AccountSwitchSettings
    lane: {
      accounts: (
        s: AccountSwitchSettings
      ) => readonly { id: string; lastAuthenticatedAt: number }[] | undefined
      hostId: (s: AccountSwitchSettings) => string | null
    }
    markSignedOut?: (accountId: string, signedOutAt: number) => void | Promise<void>
    canPrepare: () => boolean
  }
): Promise<AccountSwitchSettings | null> {
  const signedOutAt = Math.max(...affected.map((e) => e.onward!.signedOutAt))
  if (active.lastAuthenticatedAt > signedOutAt) {
    return null
  }
  await deps.markSignedOut?.(id, signedOutAt)
  // Let runKeyedSerializedOperation's queued cleanup microtask release the mutation queue before checking idle.
  await Promise.resolve()
  const settings = deps.settings()
  const latestActive = (deps.lane.accounts(settings) ?? []).find((account) => account.id === id)
  return deps.lane.hostId(settings) === id &&
    latestActive !== undefined &&
    latestActive.lastAuthenticatedAt <= signedOutAt &&
    automaticAccountSwitchAfter(settings, provider) === after &&
    deps.canPrepare() &&
    isCurrent()
    ? settings
    : null
}

export async function prepareAgyOnwardCut(
  ctx: {
    trigger: AutomaticAccountSwitchCut
    cutId: string
    source: string
    handled: ReadonlySet<string>
    snapshot: {
      selected: { email: string | null; displayName?: string; updatedAt: number }
      accountCount: number
    }
    service: Parameters<typeof markAntigravityVaultAccountSignedOut>[0]
    stillValid: () => boolean
  },
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: HandledCutsPatch) => void
    flushState: () => Promise<void>
  },
  onSettingsUpdated: () => void,
  reasons: AutomaticAccountSwitchSkip[]
) {
  const { trigger, cutId, source, handled, snapshot, service, stillValid } = ctx
  if (!trigger.onward) {
    return {
      skip: false as const,
      movedMeta: {},
      pushReason: async (reason: AutomaticAccountSwitchSkipReason) => {
        reasons.push({ cut: trigger, reason })
      }
    }
  }
  const outCount = countAutomaticSwitchOutMarkers(handled, cutId)
  const hop = outCount + 1
  const onwardReason: UsageLimitOnwardFailureReason = trigger.onward.reason ?? 'notSignedIn'
  if (
    !isOnwardSwitchCutEligible(handled, cutId, source, undefined, trigger.onward.hops) ||
    (onwardReason === 'notSignedIn' &&
      (snapshot.selected.updatedAt > trigger.onward.signedOutAt ||
        (await markAntigravityVaultAccountSignedOut(
          service,
          source,
          trigger.onward.signedOutAt
        )) !== true ||
        !stillValid()))
  ) {
    return { skip: true as const }
  }
  const label = getOptionalEmailAccountInlineLabel(snapshot.selected, 'Google account')
  const stopCut = async (reason: AutomaticAccountSwitchSkipReason) => {
    deps.saveState(recordHandledSwitchCuts(deps.settings(), 'antigravity', [`${cutId}:stop`]))
    reasons.push({ cut: trigger, reason, onwardFrom: label, onwardReason, hop })
    onSettingsUpdated()
    await deps.flushState()
  }
  if (outCount >= onwardSwitchMaxHops(snapshot.accountCount)) {
    await stopCut('no-other-account')
    return { skip: true as const }
  }
  return {
    skip: false as const,
    movedMeta: { movedFrom: label, onwardReason, hop },
    pushReason: async (reason: AutomaticAccountSwitchSkipReason) => {
      if (onwardReason === 'modelUnavailable' && reason === 'all-cooling-down') {
        reasons.push({ cut: trigger, reason, onwardFrom: label, onwardReason, hop })
        return
      }
      await stopCut(reason)
    }
  }
}
