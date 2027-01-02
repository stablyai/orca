import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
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
import { standingRefusals } from './account-refusals'
import { recheckCoolingDownLogins, resolveNextHostAccount } from './next-account-resolution'
import { codexModelRanking } from './codex-model-catalog'
import { logNoAccountOnce } from './next-account-skip-log'
import {
  MANAGED_ACCOUNT_LANES,
  provenManagedSwitchCooldown,
  recoverySubject,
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
  limitedAccountToWaitOn,
  markManagedOnwardSignedOut,
  onwardSwitchMeta,
  stoppedWithoutPlan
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
}
export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts' | 'accountFallbackCooldowns'
>
export { MANAGED_ACCOUNT_LANES, createManagedRollbackRecorder }
type Deps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits:
    | (Pick<RateLimitService, 'cachedAccountUsage'> &
        Partial<Pick<RateLimitService, 'readOtherAccounts' | 'onUsageRevision'>>)
    | null
  hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  /** Whether a Claude launch on this home bills an API key or gateway, its login shell included. */
  usesNonSubscriptionAuth?: (home: string) => Promise<boolean>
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
  { provider, cuts, isCurrent, hasRoom, commitAtCut, stop }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const now = deps.now()
  let after = automaticAccountSwitchAfter(settings, provider)
  const launchEnv = deps.launchEnv()
  if (
    after >= now ||
    !deps.canPrepare() ||
    initialSwitchStop(provider, launchEnv, false) === 'external_login'
  ) {
    return stop?.(initialSwitchStop(provider, launchEnv, after >= now))
  }
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  const timed = <T>(p: Promise<T>) => withTimeoutResult(p, Math.max(1, deadlineAt - deps.now()))
  let accounts = deps.lane.accounts(settings) ?? []
  const checkHome =
    provider === 'claude'
      ? (p: string) =>
          timed(
            hasClaudeNonSubscriptionSettingsEnv(p).then(
              (inSettings) => inSettings || (deps.usesNonSubscriptionAuth?.(p) ?? false)
            )
          )
      : undefined
  settings = await recordManagedSourceCooldowns(provider, cuts, after, now, accounts, isCurrent, {
    ...deps,
    skipHome: checkHome && ((p) => checkHome(p).then((r) => !r.ok || r.value))
  })
  after = automaticAccountSwitchAfter(settings, provider)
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
    isCurrent,
    hasRoom
  )
  const first = pending.find((c) => !c.spentHost) ?? pending[0]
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
  const local = pending.filter(
    (c) => !c.spentHost && (onward || sameAccountHome(c.home, launch)) && isCurrent(c)
  )
  const affected = local.length ? local : pending.filter((c) => c.spentHost && isCurrent(c))
  const trigger = affected[0]
  const active = accounts.find((account) => account.id === id)
  if (!trigger || (id !== null && !active)) {
    return stop?.('source_unknown')
  }
  const billing = checkHome && (await checkHome(launch.path))
  if (billing && (!billing.ok || billing.value)) {
    return stop?.(billing.ok ? { external: new Set(affected.map((c) => c.id)) } : 'timeout')
  }
  const labelOf = (account: { id: string; email: string }) =>
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
    account.email
  const withoutPlan = stoppedWithoutPlan(affected)
  const { onwardFrom, onwardHop, reasonResult } = onwardSwitchMeta(
    onward,
    handled,
    affected,
    cutIdOf,
    active && !withoutPlan ? labelOf(active) : undefined,
    { provider, settings: deps.settings, saveState: deps.saveState }
  )
  if (onward && id !== null && active) {
    const next = await markManagedOnwardSignedOut(
      provider,
      id,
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
    const activeAccount = { id, home: launch.path, coveredBySystemDefault: covered }
    const affectedChats = affected.map(recoverySubject)
    const rankModels = codexModelRanking({ provider, settings, activeAccount, affectedChats, now })
    const search = async () => {
      const now = deps.now()
      const obs = deps.rateLimits?.cachedAccountUsage(provider, true)
      const blockedHomes = trigger.spentHost && new Set<string>()
      const lists = affected.map(({ home, cut }) => {
        if (
          blockedHomes &&
          isLegacyAgentSessionAccountHome(home) &&
          cdCodec.effectiveCutCooldownResetAt(cut, now) > now
        ) {
          blockedHomes.add(normalizeRuntimePathForComparison(home.path))
        }
        return standingRefusals(onward ? undefined : cut.refused, now, provider, settings, obs)
      })
      const pick = (mode: 'some' | 'every') =>
        resolveNextHostAccount({
          provider,
          settings: deps.settings(),
          refused: (account, home) =>
            blockedHomes?.has(normalizeRuntimePathForComparison(home)) ||
            lists[mode]((list) => list.has(account)),
          observations: obs,
          cooldowns: settings.accountCooldowns?.[provider],
          launchEnv,
          activeAccount,
          affectedChats,
          skipHistoryCheck: true,
          recordsRenewed: true,
          rankModels,
          now,
          assertCurrent
        })
      const first = await bound(pick('some'))
      return 'reason' in first && lists.length > 1 && lists.some((list) => list.size)
        ? bound(pick('every'))
        : first
    }
    let next = await search()
    let reread: AutomaticAccountSwitchResult['reread']
    // Leave time to select an account after a read that never answers.
    const wait = Math.min(10_000, deadlineAt - deps.now() - 3_000)
    assertCurrent()
    const pending =
      !onward &&
      next.unread &&
      wait > 0 &&
      deps.rateLimits?.readOtherAccounts?.(provider, next.unread)
    if (pending) {
      const before = next
      // A usage update can clear guessed cooldowns during the read. Recheck all other settings.
      const syncCooldowns = () => {
        const { accountCooldowns, accountFallbackCooldowns } = deps.settings()
        settings = { ...settings, accountCooldowns, accountFallbackCooldowns }
      }
      const room = Promise.withResolvers<void>()
      const off = deps.rateLimits?.onUsageRevision?.(() => {
        syncCooldowns()
        const stopWaiting = (found: typeof next) =>
          'candidate' in found && !found.unread && room.resolve()
        void search().then(stopWaiting, () => room.resolve())
      })
      const settled = Promise.race([pending.catch(() => {}), room.promise])
      const read = await withTimeoutResult(settled, wait).finally(off)
      syncCooldowns()
      assertCurrent()
      next = await search()
      assertCurrent()
      const idOf = (found: typeof next) => ('candidate' in found ? found.candidate.id : undefined)
      reread = !read.ok ? 'timeout' : idOf(next) === idOf(before) ? 'no_help' : 'helped'
    }
    // With nobody to take over, wait where usage comes back, not on an account without a plan.
    const waitOn =
      'reason' in next && withoutPlan ? limitedAccountToWaitOn(affected, next.skipped) : undefined
    const limited = accounts.find((account) => account.id === waitOn)
    if ('reason' in next && !limited) {
      const checked = await timed(recheckCoolingDownLogins(next))
      assertCurrent()
      next = checked.ok ? checked.value : next
    }
    logNoAccountOnce(provider, next)
    if (limited) {
      next = { candidate: { id: limited.id, label: labelOf(limited) } }
    }
    const handledIds = affected.map((entry) =>
      onward && id !== null ? automaticSwitchOutMarker(cutIdOf(entry), id) : cutIdOf(entry)
    )
    if ('reason' in next) {
      const res = { ...reasonResult(next.reason), ...(reread && { reread }) }
      return next.cooldownRoom ? { ...res, cooldownRoom: next.cooldownRoom } : res
    }
    return await commitAtCut(trigger, async () => {
      if (!current() || deps.now() >= deadlineAt) {
        return stop?.(deps.now() >= deadlineAt ? 'timeout' : 'person_or_newer_work')
      }
      const payer = () => cdCodec.hostCooldownPayer(provider, id, covered)
      const rec = createManagedRollbackRecorder(
        provider,
        deps,
        () => current() && deps.now() < deadlineAt && (trigger.spentHost?.() ?? true),
        superseded,
        next.renewed,
        () => provenManagedSwitchCooldown(provider, affected, handled, onward, now, payer, deps),
        handledIds,
        onward || !!trigger.spentHost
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
          ...(reread && { reread }),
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
