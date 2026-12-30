import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { getOptionalEmailAccountInlineLabel } from '../../../shared/agent-accounts/managed-account-display-names'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  automaticAccountSwitchAfter,
  readHandledSwitchRoot,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import {
  isEligibleSwitchChain,
  nextManagedSwitchState,
  recordNoSubscriptionCooldown
} from './automatic-switch-source-recording'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  markAntigravityVaultAccountSignedOut,
  restoreAutomaticSwitchStatePatch,
  stopOnwardSwitchCuts,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import type { SkippedAccountCandidate } from './next-account-skip-log'
import {
  switchCutMatchesSelection,
  type AutomaticAccountSwitchCut,
  type AutomaticAccountSwitchSkip,
  type AutomaticSwitchAdapter
} from './automatic-switch-adapter'
import {
  countAutomaticSwitchOutMarkers,
  failedContinueFence,
  formatHandledSwitchWalkEntry,
  isOnwardSwitchCutEligible,
  onTimedOutSelect
} from './automatic-switch-onward'

export function buildOnwardSwitchCut(
  id: string,
  record: AgentSessionRecord,
  cut: HostUsageLimitCut & { turnEndedAt: number },
  cutId: string,
  adapter: AutomaticSwitchAdapter | undefined
): AutomaticAccountSwitchCut | undefined {
  if (!cut.signedOut || !adapter) {
    return undefined
  }
  const quota = (cut.signedOut.cause ?? 'signed-out') !== 'signed-out'
  const fence = failedContinueFence(record, cut)
  const { accountId: failed, home } = usageLimitCutLaunch(record, fence)
  if (quota && failed === undefined) {
    return undefined
  }
  const onwardAccountId =
    adapter.onwardAccount?.(cutId, record, failed) ??
    (quota && failed && adapter.followHostMove?.(cutId, failed, cut.turnEndedAt, true, false)
      ? failed
      : undefined)
  const original = usageLimitCutLaunch(record, cut.fence, cut.launchAccount).accountId
  if (!onwardAccountId || onwardAccountId === original) {
    return undefined
  }
  return {
    id,
    record,
    cut,
    home: home ?? record.accountHome,
    launchedAccountId: onwardAccountId,
    onward: {
      accountId: onwardAccountId,
      signedOutAt: cut.signedOut.at,
      ...(cut.signedOut.cause ? { cause: cut.signedOut.cause } : {}),
      ...(cut.signedOut.resetsAt !== undefined ? { resetsAt: cut.signedOut.resetsAt } : {}),
      ...(cut.signedOut.noSubscription ? { noSubscription: cut.signedOut.noSubscription } : {})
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
    saveState: (
      patch: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>
    ) => void
  }
) {
  const onwardHop = onward
    ? Math.max(
        ...cuts.map((e) => e.onward?.hop ?? countAutomaticSwitchOutMarkers(handled, cutIdOf(e)) + 1)
      )
    : undefined
  const onwardFrom = onward ? fromLabel : undefined
  return {
    ...(onwardFrom ? { onwardFrom } : {}),
    ...(onwardHop !== undefined ? { onwardHop } : {}),
    reasonResult: (reason: AutomaticAccountSwitchSkipReason) =>
      onward && stop
        ? stopOnwardSwitchCuts(
            stop.settings(),
            stop.provider,
            cuts,
            cutIdOf,
            reason,
            onwardFrom,
            onwardHop,
            stop.saveState
          )
        : { reasons: cuts.map((cut) => ({ cut, reason })) }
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
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  hasRoom?: (cut: AutomaticAccountSwitchCut) => boolean
): { onward: boolean; pending: AutomaticAccountSwitchCut[] } {
  const eligible = cuts.filter((c) => {
    if (
      !isEligibleSwitchChain(c.cut.chain) ||
      c.cut.turnEndedAt <= after ||
      c.cut.turnEndedAt > now ||
      !isCurrent(c)
    ) {
      return false
    }
    const cutId = cutIdOf(c)
    return c.onward
      ? c.onward.accountId === id &&
          isOnwardSwitchCutEligible(handled, cutId, id, accountCount, {
            delivered: c.onward.delivered
          })
      : (c.spentHost ||
          (cutResetAt(c.cut, now) > now && switchCutMatchesSelection(c, id) && !hasRoom?.(c))) &&
          !readHandledSwitchRoot(handled, cutId).present
  })
  const onward = eligible.some((c) => c.onward !== undefined)
  return { onward, pending: eligible.filter((c) => Boolean(c.onward) === onward) }
}

/** Signing in again doesn't help this account: Claude refuses its plan, not its login. */
export const stoppedWithoutPlan = (cuts: readonly AutomaticAccountSwitchCut[]): boolean =>
  cuts.length > 0 && cuts.every((cut) => cut.onward?.noSubscription)

/** The limited account the walk began on, still waiting for its usage to reset. */
export const limitedAccountToWaitOn = (
  cuts: readonly AutomaticAccountSwitchCut[],
  skipped: readonly SkippedAccountCandidate[] | undefined
): string | undefined =>
  skipped?.find(
    ({ id, reason }) =>
      reason === 'coolingDown' &&
      cuts.some((cut) => cut.onward?.noSubscription?.limitedAccountId === id)
  )?.id

export async function markManagedOnwardSignedOut(
  provider: 'claude' | 'codex',
  id: string,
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
    saveState: (patch: AccountSwitchStatePatch) => void
    now: () => number
    canPrepare: () => boolean
  }
): Promise<AccountSwitchSettings | null> {
  const signedOutAt = Math.max(...affected.map((e) => e.onward!.signedOutAt))
  const active = deps.lane.accounts(deps.settings())?.find((account) => account.id === id)
  if (!active || active.lastAuthenticatedAt > signedOutAt) {
    return null
  }
  if (stoppedWithoutPlan(affected)) {
    recordNoSubscriptionCooldown(provider, id, signedOutAt, deps.now(), deps)
  } else {
    await deps.markSignedOut?.(id, signedOutAt)
  }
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
    saveState: (
      patch: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>
    ) => void
    flushState: () => Promise<void>
  },
  onSettingsUpdated: () => void,
  reasons: AutomaticAccountSwitchSkip[]
) {
  const { trigger, cutId, source, handled, snapshot, service, stillValid } = ctx
  if (!trigger.onward) {
    return {
      skip: false as const,
      cause: undefined,
      exhausted: false as const,
      pushReason: async (reason: AutomaticAccountSwitchSkipReason) =>
        void reasons.push({ cut: trigger, reason })
    }
  }
  const cause = trigger.onward.cause ?? 'signed-out'
  const root = readHandledSwitchRoot(handled, cutId)
  const hop = root.visited.size + 1
  if (
    !root.present ||
    root.stopped ||
    root.visited.has(source) ||
    (cause === 'signed-out' &&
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
  const label =
    cause === 'signed-out'
      ? getOptionalEmailAccountInlineLabel(snapshot.selected, 'Google account')
      : undefined
  const exhausted = !isOnwardSwitchCutEligible(handled, cutId, source, snapshot.accountCount, {
    maxHops: Infinity
  })
  const pushReason = async (reason: AutomaticAccountSwitchSkipReason) => {
    const stopResult = stopOnwardSwitchCuts(
      deps.settings(),
      'antigravity',
      [trigger],
      () => cutId,
      reason,
      label,
      hop,
      deps.saveState,
      () => formatHandledSwitchWalkEntry(cutId, [source], true)
    )
    reasons.push(...stopResult.reasons.map((entry) => ({ ...entry, onwardCause: cause })))
    onSettingsUpdated()
    await deps.flushState()
  }
  return { skip: false as const, cause, exhausted, hop, label, pushReason }
}

export type ManagedRollbackDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  now: () => number
}

export function createManagedRollbackRecorder(
  provider: OrderedAccountProvider,
  deps: ManagedRollbackDeps,
  current: () => boolean,
  superseded: Error,
  renewed: readonly string[] | undefined,
  resolveCooldown: () => codec.CooldownUpdates & { resetAt: number } = () => ({
    ...codec.emptyCooldownUpdates(),
    resetAt: Infinity
  }),
  handledIds: readonly string[] = [],
  onward = false
) {
  let undo: (() => void) | undefined
  return {
    beforeCommit: (stillIdle: () => boolean) => {
      const at = deps.now()
      const cd = resolveCooldown()
      if (!stillIdle() || !current() || (!onward && cd.resetAt <= at)) {
        throw superseded
      }
      if (!handledIds.length && !renewed?.length) {
        return
      }
      const before = deps.settings()
      const rec = nextManagedSwitchState(before, provider, cd, handledIds, at, renewed)
      deps.saveState(rec)
      undo = () => {
        const patch = restoreAutomaticSwitchStatePatch(deps.settings(), before, rec, provider)
        if (patch) {
          deps.saveState(patch)
        }
      }
    },
    rollback: () => undo?.(),
    watchTimeout: (
      selectP: Parameters<typeof onTimedOutSelect>[0],
      expectedId: string,
      sameHost: () => boolean
    ) =>
      onTimedOutSelect(selectP, expectedId, (ok) => {
        if (!ok && sameHost()) {
          undo?.()
        }
      })
  }
}
