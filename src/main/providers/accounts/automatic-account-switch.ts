import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  hasClaudeNonSubscriptionSettingsEnv,
  collectRecoveryHistorySubjects
} from './account-recovery-history'
import { chooseQuotaGroup, recoveredQuotaResets, exhaustedFollow } from './automatic-switch-quota'
import { recordManagedSourceCooldowns as recordSources } from './automatic-switch-source-recording'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { hostCooldownAccountKey, resolveNextHostAccountLogged } from './next-account-resolution'
import {
  type ManagedSwitchDeps as Deps,
  MANAGED_ACCOUNT_LANES,
  provenManagedSwitchCooldown,
  type AutomaticAccountSwitchRequest,
  type AccountSwitchStatePatch,
  type AutomaticAccountSwitchCut,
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
export { MANAGED_ACCOUNT_LANES, type AutomaticAccountSwitchCut }
export type { AutomaticAccountSwitchRequest, AccountSwitchStatePatch }
const superseded = new Error('Automatic account switch superseded')

export const automaticSwitchCutIdentity = (
  id: string,
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => `${id}:${usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  input: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  return chooseQuotaGroup(input.cuts, (cuts, sources) =>
    planSwitch({ ...input, cuts }, deps, sources)
  )
}

async function planSwitch(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps,
  sources: readonly AutomaticAccountSwitchCut[]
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
    return
  }
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  const bound = <T>(p: Promise<T>) => boundedSwitchAwait(p, deadlineAt, deps.now, superseded)
  const timed = <T>(p: Promise<T>) => withTimeoutResult(p, Math.max(1, deadlineAt - deps.now()))
  let accounts = deps.lane.accounts(settings) ?? []
  const skipHome =
    provider === 'claude'
      ? (p: string) => timed(hasClaudeNonSubscriptionSettingsEnv(p)).then((r) => !r.ok || r.value)
      : undefined
  // Record verified source cooldowns independently of current selection, backups, or switch outcome.
  const src = { ...deps, skipHome }
  settings = await recordSources(provider, sources, after, now, accounts, isCurrent, src)
  after = automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return
  }
  const blocked = cuts[0]?.blockedFollowTarget
  if (blocked && deps.lane.hostId(settings) !== blocked) {
    return
  }
  const id = blocked ? (cuts[0]?.launchedAccountId ?? null) : deps.lane.hostId(settings)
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
    cutCooldownResetAt,
    isCurrent
  )
  const first = pending[0]
  if (!first) {
    return
  }
  const launchP = blocked
    ? first.home
    : first.record
      ? deps.launchHome(first.record)
      : deps.hostLaunchHome?.()
  const launch = launchP
    ? await timed(Promise.resolve(launchP)).then((r) => (r.ok ? r.value : null))
    : null
  if (
    !launch ||
    !isLegacyAgentSessionAccountHome(launch) ||
    !sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane)
  ) {
    return
  }
  const affected = pending.filter(
    (c) => (onward || sameAccountHome(c.home, launch)) && isCurrent(c)
  )
  const trigger = affected[0]
  const active = accounts.find((account) => account.id === id)
  if (!trigger || (id !== null && !active) || (skipHome && (await skipHome(launch.path)))) {
    return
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
      return
    }
    settings = next
    accounts = deps.lane.accounts(settings) ?? []
    paused = readPausedAccountIds(settings, provider)
  }
  const otherReason = otherHostAccountsSkipReason(accounts, id, paused)
  if (otherReason) {
    return blocked ? undefined : reasonResult(otherReason)
  }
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
    const defer = deps.deferChatHistory && affected.every((c) => c.record)
    const affectedChats = defer
      ? affected.map((c) => ({ record: c.record! }))
      : await bound(
          collectRecoveryHistorySubjects(
            affected,
            deps.transcript,
            launchEnv,
            assertCurrent,
            provider === 'codex' ? settings : undefined
          )
        )
    if (!affectedChats) {
      return reasonResult('history-cannot-move')
    }
    const next = await bound(
      resolveNextHostAccountLogged({
        provider,
        settings: deps.settings(),
        observations: deps.rateLimits?.cachedAccountUsage(provider, true),
        cooldowns: settings.accountCooldowns?.[provider],
        launchEnv,
        activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
        affectedChats,
        quota: trigger.cut.quota,
        skipHistoryCheck: defer,
        now,
        assertCurrent
      })
    )
    if (!preparing()) {
      return
    }
    if (blocked) {
      return exhaustedFollow(next, blocked) ? reasonResult('all-cooling-down') : undefined
    }
    const handledIds = affected.map((entry) =>
      onward && id !== null ? automaticSwitchOutMarker(cutIdOf(entry), id) : cutIdOf(entry)
    )
    if ('reason' in next) {
      if (next.recoveredIds) {
        return { reasons: [], recovered: recoveredQuotaResets(affected, next.recoveredIds, now) }
      }
      return reasonResult(next.reason)
    }
    const { sourceKey, resetAt } = provenManagedSwitchCooldown(
      provider,
      affected,
      onward,
      now,
      cutCooldownResetAt,
      () => hostCooldownAccountKey(provider, id, covered)
    )
    return await commitAtCut(trigger, async () => {
      if (!current() || deps.now() >= deadlineAt) {
        return
      }
      const rec = createManagedRollbackRecorder(
        provider,
        sourceKey,
        resetAt,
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
          return undefined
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
          return undefined
        }
        settled = true
        if (error !== superseded) {
          throw error
        }
        return undefined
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
    return undefined
  }
}
