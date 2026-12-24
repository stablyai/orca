import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import * as cdCodec from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  automaticAccountSwitchAfter,
  readAutomaticAccountSwitchHandledCuts,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  initialSwitchStop,
  hasClaudeNonSubscriptionSettingsEnv,
  type RecoveryTranscriptReader
} from './account-recovery-history'
import { recordManagedSourceCooldowns } from './automatic-switch-source-recording'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { resolveNextHostAccountLogged } from './next-account-resolution'
import {
  MANAGED_ACCOUNT_LANES,
  provenManagedSwitchCooldown,
  type AutomaticAccountSwitchCut,
  type HostAutomaticAccountSwitchRequest,
  type AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  automaticSwitchOutMarker,
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import {
  createManagedRollbackRecorder,
  filterManagedSwitchCuts,
  markManagedOnwardSignedOut,
  onwardSwitchMeta
} from './automatic-switch-onward-cuts'
import {
  otherHostAccountsSkipReason,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type ManagedAccountLane
} from './automatic-switch-reason'

export { sameAutomaticSwitchSettings, type AccountSwitchSettings, type ManagedAccountLane }
export type { AutomaticAccountSwitchCut }
export type AutomaticAccountSwitchRequest = Omit<HostAutomaticAccountSwitchRequest, 'hostId'> & {
  provider: OrderedAccountProvider
  /** Cuts whose source limit is recorded but which never move the selection (pinned workspaces). */
  sourceOnlyCuts?: readonly AutomaticAccountSwitchCut[]
}
export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts' | 'accountFallbackCooldowns'
>
export { MANAGED_ACCOUNT_LANES }
type Deps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}

export const automaticSwitchCutIdentity = (
  id: string,
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => `${id}:${usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, sourceOnlyCuts = [], commitAtCut, stop }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const now = deps.now()
  let after = automaticAccountSwitchAfter(settings, provider)
  const launchEnv = deps.launchEnv()
  if (
    after >= now ||
    !deps.canPrepare() ||
    (provider === 'claude' && CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim()))
  ) {
    return stop?.(initialSwitchStop(provider, launchEnv, after >= now))
  }
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  const timed = <T>(p: Promise<T>) => withTimeoutResult(p, Math.max(1, deadlineAt - deps.now()))
  let accounts = deps.lane.accounts(settings) ?? []
  const checkHome =
    provider === 'claude' ? (p: string) => timed(hasClaudeNonSubscriptionSettingsEnv(p)) : undefined
  const seen = [...cuts, ...sourceOnlyCuts]
  settings = await recordManagedSourceCooldowns(provider, seen, after, now, accounts, isCurrent, {
    ...deps,
    skipHome: checkHome && ((p) => checkHome(p).then((r) => !r.ok || r.value))
  })
  after = automaticAccountSwitchAfter(settings, provider)
  if (cuts.length === 0) {
    return
  }
  if (after >= now || !deps.canPrepare()) {
    return stop?.('person_or_newer_work')
  }
  const id = deps.lane.hostId(settings)
  accounts = deps.lane.accounts(settings) ?? []
  let paused = readPausedAccountIds(settings, provider)
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  const cutIdOf = (e: AutomaticAccountSwitchCut) => automaticSwitchCutIdentity(e.id, e.cut)
  const { onward, pending } = filterManagedSwitchCuts(
    cuts,
    after,
    now,
    id,
    accounts.length,
    handled,
    cutIdOf,
    cdCodec.effectiveCutCooldownResetAt,
    isCurrent
  )
  const first = pending[0]
  const launchP = first?.record
    ? deps.launchHome(first.record)
    : first
      ? deps.hostLaunchHome?.()
      : null
  const launch = launchP
    ? await timed(Promise.resolve(launchP)).then((r) => (r.ok ? r.value : null))
    : null
  if (
    !launch ||
    !isLegacyAgentSessionAccountHome(launch) ||
    !sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane)
  ) {
    return stop?.(!first ? 'source_unknown' : !launch ? 'could-not-check' : 'person_or_newer_work')
  }
  const affected = pending.filter(
    (c) => (onward || sameAccountHome(c.home, launch)) && isCurrent(c)
  )
  const trigger = affected[0]
  const active = accounts.find((account) => account.id === id)
  if (!trigger || (id !== null && !active)) {
    return stop?.('source_unknown')
  }
  const billing = checkHome && (await checkHome(launch.path))
  if (billing && (!billing.ok || billing.value)) {
    return stop?.(billing.ok ? { external: new Set(affected.map((c) => c.id)) } : 'timeout')
  }
  const { onwardFrom, onwardHop, reasonResult } = onwardSwitchMeta(
    onward,
    handled,
    affected,
    cutIdOf,
    active
      ? (getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, active.id) ??
          active.email)
      : undefined,
    { provider, settings: deps.settings, saveState: deps.saveState }
  )
  if (onward && id !== null && active) {
    const next = await markManagedOnwardSignedOut(
      provider,
      id,
      active,
      affected,
      after,
      () => isCurrent(trigger),
      deps
    )
    if (!next) {
      return stop?.('person_or_newer_work')
    }
    settings = next
    accounts = deps.lane.accounts(settings) ?? []
    paused = readPausedAccountIds(settings, provider)
  }
  const otherReason = otherHostAccountsSkipReason(accounts, id, paused)
  if (otherReason) {
    return reasonResult(otherReason)
  }
  // A module-level Error retains the backend bundle's startup stack and bytecode.
  const superseded = new Error('Automatic account switch superseded')
  const bound = <T>(p: Promise<T>) => boundedSwitchAwait(p, deadlineAt, deps.now, superseded)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const current = () =>
    sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane) &&
    isCurrent(trigger)
  const preparing = () => deps.canPrepare() && current()
  const assertCurrent = () => {
    if (!preparing()) {
      throw superseded
    }
  }
  try {
    const covered =
      active && router && !('managedHomePath' in active)
        ? (await bound(claudeRecoveryLogin(router, launchEnv)(active))).covered
        : false
    const next = await bound(
      resolveNextHostAccountLogged({
        provider,
        settings: deps.settings(),
        observations: deps.rateLimits?.cachedAccountUsage(provider, true),
        cooldowns: settings.accountCooldowns?.[provider],
        launchEnv,
        activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
        affectedChats: affected.map((c) =>
          c.record
            ? { record: c.record }
            : { accountHome: c.home, ...(c.subject?.model ? { model: c.subject.model } : {}) }
        ),
        skipHistoryCheck: true,
        now,
        assertCurrent
      })
    )
    if (!preparing()) {
      return stop?.('person_or_newer_work')
    }
    const handledIds = affected.map((entry) =>
      onward && id !== null ? automaticSwitchOutMarker(cutIdOf(entry), id) : cutIdOf(entry)
    )
    if ('reason' in next) {
      return reasonResult(next.reason)
    }
    return await commitAtCut(trigger, async () => {
      if (!current() || deps.now() >= deadlineAt) {
        return stop?.(deps.now() >= deadlineAt ? 'timeout' : 'person_or_newer_work')
      }
      const rec = createManagedRollbackRecorder(
        provider,
        () =>
          provenManagedSwitchCooldown(
            provider,
            affected,
            onward,
            now,
            () => cdCodec.hostCooldownPayer(provider, id, covered),
            deps
          ),
        handledIds,
        onward,
        deps,
        () => current() && deps.now() < deadlineAt,
        superseded
      )
      let [moved, settled] = [false, false]
      const sameHost = () => deps.lane.hostId(deps.settings()) === id
      let selectP: Promise<{ activeAccountId: string | null } | undefined> | undefined
      try {
        selectP = deps.select(next.candidate.id, rec.beforeCommit)
        const sel = selectP ? await boundedSwitchAwait(selectP, deadlineAt, deps.now) : undefined
        settled = true
        moved = sel?.activeAccountId === next.candidate.id
        if (!moved) {
          return stop?.('switch_failed')
        }
        return {
          ...trigger,
          ...(onwardFrom ? { movedFrom: onwardFrom } : {}),
          movedTo: next.candidate.label,
          ...(onwardHop !== undefined ? { hop: onwardHop } : {}),
          handled: affected
        }
      } catch (error) {
        if (error === SWITCH_BOUNDED_TIMEOUT) {
          rec.watchTimeout(selectP, next.candidate.id, sameHost)
          return stop?.('timeout')
        }
        settled = true
        if (error !== superseded) {
          throw error
        }
        return stop?.('person_or_newer_work')
      } finally {
        if (settled && !moved && sameHost()) {
          rec.rollback()
        }
      }
    })
  } catch (error) {
    if (error !== superseded) {
      throw error
    }
    return stop?.(deps.now() >= deadlineAt ? 'timeout' : 'person_or_newer_work')
  }
}
