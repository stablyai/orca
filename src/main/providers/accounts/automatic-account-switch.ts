import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { explicitLogin, roundRobinPin } from './round-robin'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import {
  automaticAccountSwitchAfter,
  nextAutomaticAccountSwitchState,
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
  collectRecoveryHistorySubjects,
  hasClaudeNonSubscriptionSettingsEnv
} from './account-recovery-history'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { hostCooldownAccountKey, resolveNextHostAccountLogged } from './next-account-resolution'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchRequest,
  ManagedSwitchDeps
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
export type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchRequest,
  AccountSwitchStatePatch
} from './automatic-switch-adapter'
export const MANAGED_ACCOUNT_LANES: Record<OrderedAccountProvider, ManagedAccountLane> = {
  claude: {
    provider: 'claude',
    accounts: (s) => s.claudeManagedAccounts,
    hostId: (s) => hostSelectionId('claude', s)
  },
  codex: {
    provider: 'codex',
    accounts: (s) => s.codexManagedAccounts,
    hostId: (s) => hostSelectionId('codex', s)
  }
}
const superseded = new Error('Automatic account switch superseded')

export const automaticSwitchCutIdentity = (
  id: string,
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => `${id}:${usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut, movePin }: AutomaticAccountSwitchRequest,
  deps: ManagedSwitchDeps
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return
  }
  const pin = cuts[0]?.record && roundRobinPin(cuts[0].record)
  if (pin && (cuts.length !== 1 || !movePin || cuts[0].onward)) {
    return
  }
  const id = pin?.roundRobinAccountId ?? deps.lane.hostId(settings)
  let accounts = deps.lane.accounts(settings) ?? []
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
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  const bound = <T>(p: Promise<T>) => boundedSwitchAwait(p, deadlineAt, deps.now, superseded)
  const timed = <T>(p: Promise<T>) => withTimeoutResult(p, Math.max(1, deadlineAt - deps.now()))
  const first = pending[0]
  if (!first) {
    return
  }
  const launchP = first.record ? deps.launchHome(first.record) : deps.hostLaunchHome?.()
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
  const launchEnv = deps.launchEnv()
  if (
    !trigger ||
    (pin && (explicitLogin({ provider, launchEnv }) || !sameAccountHome(pin, launch))) ||
    (id !== null && !active) ||
    (provider === 'claude' &&
      (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim()) ||
        (await timed(hasClaudeNonSubscriptionSettingsEnv(launch.path)).then(
          (r) => !r.ok || r.value
        ))))
  ) {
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
    return reasonResult(otherReason)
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
    const affectedChats = await bound(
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
        activeAccount: { id, home: launch.path, coveredBySystemDefault: covered, pinned: !!pin },
        affectedChats,
        now,
        assertCurrent
      })
    )
    if (!preparing()) {
      return
    }
    const handledIds = affected.map((entry) =>
      onward && id !== null ? automaticSwitchOutMarker(cutIdOf(entry), id) : cutIdOf(entry)
    )
    if ('reason' in next) {
      return reasonResult(next.reason)
    }
    const sourceKey = onward ? undefined : hostCooldownAccountKey(provider, id, covered)
    const resetAt = onward ? 0 : Math.max(0, ...affected.map((e) => cutCooldownResetAt(e.cut, now)))
    return await commitAtCut(trigger, async () => {
      if (!current() || deps.now() >= deadlineAt) {
        return
      }
      if (pin) {
        if (!movePin || !next.home) {
          return
        }
        // The journal may commit after the sweep times out. Settle its bookkeeping exactly once.
        const committed = movePin(next.candidate.id, next.home, () => {
          assertCurrent()
          if (deps.now() >= Math.min(resetAt, deadlineAt)) {
            throw superseded
          }
        }).then((record) => {
          const saved = roundRobinPin(record)
          if (saved?.roundRobinAccountId !== next.candidate.id || saved.path !== next.home) {
            throw superseded
          }
          const latest = deps.settings()
          const at = deps.now()
          deps.saveState(
            nextAutomaticAccountSwitchState(latest, provider, sourceKey, resetAt, handledIds, at)
          )
        })
        await bound(committed)
        return { ...trigger, movedTo: next.candidate.label }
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
