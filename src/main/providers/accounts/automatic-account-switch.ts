import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import * as cdCodec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as hostSettings from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import * as chain from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import * as hist from './account-recovery-history'
import * as srcRec from './automatic-switch-source-recording'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { resolveNextHostAccountLogged } from './next-account-resolution'
import * as adp from './automatic-switch-adapter'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import * as onw from './automatic-switch-onward'
import * as onwCuts from './automatic-switch-onward-cuts'
import * as rsn from './automatic-switch-reason'

export {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type ManagedAccountLane
} from './automatic-switch-reason'
export type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'
export { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
export type AutomaticAccountSwitchRequest = {
  provider: OrderedAccountProvider
  cuts: readonly adp.AutomaticAccountSwitchCut[]
  isCurrent: (cut: adp.AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(
    cut: adp.AutomaticAccountSwitchCut,
    run: () => Promise<T>
  ) => Promise<T | undefined>
}
export type AccountSwitchStatePatch = Pick<
  hostSettings.AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts' | 'accountFallbackCooldowns'
>
type Deps = {
  lane: rsn.ManagedAccountLane
  settings: () => rsn.AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: hist.RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}

export const automaticSwitchCutIdentity = (
  id: string,
  cut: Pick<chain.HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => `${id}:${chain.usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<adp.AutomaticAccountSwitchOutcome> {
  let settings = deps.settings()
  const now = deps.now()
  let after = hostSettings.automaticAccountSwitchAfter(settings, provider)
  const launchEnv = deps.launchEnv()
  const stop = (stopped: adp.AutomaticAccountSwitchStop['stopped']) => ({ stopped })
  const early =
    after >= now || !deps.canPrepare()
      ? 'person_or_newer_work'
      : provider === 'claude' && CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim())
        ? 'external_login'
        : undefined
  if (early) {
    return stop(early)
  }
  const deadlineAt = now + onw.SWITCH_LOCAL_OP_TIMEOUT_MS
  const timed = <T>(p: Promise<T>) => withTimeoutResult(p, Math.max(1, deadlineAt - deps.now()))
  let accounts = deps.lane.accounts(settings) ?? []
  const skipHome =
    provider === 'claude'
      ? (p: string) =>
          timed(hist.hasClaudeNonSubscriptionSettingsEnv(p)).then((r) => !r.ok || r.value)
      : undefined
  settings = await srcRec.recordManagedSourceCooldowns(
    provider,
    cuts,
    after,
    now,
    accounts,
    isCurrent,
    { ...deps, skipHome }
  )
  after = hostSettings.automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return stop('person_or_newer_work')
  }
  const id = deps.lane.hostId(settings)
  accounts = deps.lane.accounts(settings) ?? []
  let paused = readPausedAccountIds(settings, provider)
  const handled = hostSettings.readAutomaticAccountSwitchHandledCuts(settings, provider)
  const cutIdOf = (e: adp.AutomaticAccountSwitchCut) => automaticSwitchCutIdentity(e.id, e.cut)
  const { onward, pending } = onwCuts.filterManagedSwitchCuts(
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
  if (!first) {
    const notElig = cuts.length > 0 && cuts.every((c) => !srcRec.isEligibleSwitchChain(c.cut.chain))
    return stop(notElig ? 'not_eligible' : 'person_or_newer_work')
  }
  const launchP = first.record ? deps.launchHome(first.record) : deps.hostLaunchHome?.()
  const launchRes = launchP ? await timed(Promise.resolve(launchP)) : null
  const launch = launchRes?.ok ? launchRes.value : null
  const sameSettings = rsn.sameAutomaticSwitchSettings(
    provider,
    settings,
    deps.settings(),
    deps.lane
  )
  if (!launchRes?.ok || !launch || !isLegacyAgentSessionAccountHome(launch) || !sameSettings) {
    const why =
      launchRes && !launchRes.ok
        ? 'timeout'
        : !launch || !isLegacyAgentSessionAccountHome(launch)
          ? 'could-not-check'
          : 'person_or_newer_work'
    return stop(why)
  }
  const affected = pending.filter(
    (c) => (onward || sameAccountHome(c.home, launch)) && isCurrent(c)
  )
  const trigger = affected[0]
  const active = accounts.find((account) => account.id === id)
  if (!trigger || (id !== null && !active)) {
    const unknown =
      (id !== null && !active) ||
      pending.some(
        (c) =>
          isCurrent(c) && (c.sourceProof?.kind === 'unknown' || c.sourceProof?.kind === 'legacy')
      )
    return stop(unknown ? 'source_unknown' : 'person_or_newer_work')
  }
  if (provider === 'claude') {
    const nonSub = await timed(hist.hasClaudeNonSubscriptionSettingsEnv(launch.path))
    if (!nonSub.ok || nonSub.value) {
      return stop(nonSub.ok ? 'external_login' : 'timeout')
    }
  }
  const { onwardFrom, onwardHop, reasonResult } = onwCuts.onwardSwitchMeta(
    onward,
    handled,
    affected,
    cutIdOf,
    active &&
      (getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, active.id) ??
        active.email),
    { provider, settings: deps.settings, saveState: deps.saveState }
  )
  if (onward && id !== null && active) {
    const next = await onwCuts.markManagedOnwardSignedOut(
      provider,
      id,
      active,
      affected,
      after,
      () => isCurrent(trigger),
      deps
    )
    if (!next) {
      return stop('person_or_newer_work')
    }
    settings = next
    accounts = deps.lane.accounts(settings) ?? []
    paused = readPausedAccountIds(settings, provider)
  }
  const otherReason = rsn.otherHostAccountsSkipReason(accounts, id, paused)
  if (otherReason) {
    return reasonResult(otherReason)
  }
  // A module-level Error retains the backend bundle's startup stack and bytecode.
  const superseded = new Error('Automatic account switch superseded')
  const bound = <T>(p: Promise<T>) => onw.boundedSwitchAwait(p, deadlineAt, deps.now)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const current = () =>
    rsn.sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane) &&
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
    const chats = affected.map((c) =>
      c.record
        ? { record: c.record }
        : { accountHome: c.home, ...(c.subject?.model ? { model: c.subject.model } : {}) }
    )
    const next = await bound(
      resolveNextHostAccountLogged({
        provider,
        settings: deps.settings(),
        observations: deps.rateLimits?.cachedAccountUsage(provider, true),
        cooldowns: settings.accountCooldowns?.[provider],
        launchEnv,
        activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
        affectedChats: chats,
        skipHistoryCheck: true,
        now,
        assertCurrent
      })
    )
    if (!preparing()) {
      return stop('person_or_newer_work')
    }
    const handledIds = affected.map((e) =>
      onward && id !== null ? onw.automaticSwitchOutMarker(cutIdOf(e), id) : cutIdOf(e)
    )
    if ('reason' in next) {
      return reasonResult(next.reason)
    }
    const payer = () => cdCodec.hostCooldownPayer(provider, id, covered)
    const cd = () => adp.provenManagedSwitchCooldown(provider, affected, onward, now, payer, deps)
    const stillValid = () => current() && deps.now() < deadlineAt
    const committed = await commitAtCut(trigger, async () => {
      if (!stillValid()) {
        return stop(current() ? 'timeout' : 'person_or_newer_work')
      }
      const rec = onwCuts.createManagedRollbackRecorder(
        provider,
        cd,
        handledIds,
        onward,
        deps,
        stillValid,
        superseded
      )
      let [moved, settled] = [false, false]
      const sameHost = () => deps.lane.hostId(deps.settings()) === id
      let selectP: Promise<{ activeAccountId: string | null } | undefined> | undefined
      try {
        selectP = deps.select(next.candidate.id, rec.beforeCommit)
        const sel = selectP
          ? await onw.boundedSwitchAwait(selectP, deadlineAt, deps.now)
          : undefined
        settled = true
        moved = sel?.activeAccountId === next.candidate.id
        return moved
          ? {
              ...trigger,
              ...(onwardFrom ? { movedFrom: onwardFrom } : {}),
              movedTo: next.candidate.label,
              ...(onwardHop !== undefined ? { hop: onwardHop } : {}),
              handled: affected
            }
          : stop(!selectP || !current() ? 'person_or_newer_work' : 'switch_failed')
      } catch (error) {
        if (error === onw.SWITCH_BOUNDED_TIMEOUT) {
          rec.watchTimeout(selectP, next.candidate.id, sameHost)
          return stop('timeout')
        }
        settled = true
        if (error !== superseded) {
          throw error
        }
        return stop('person_or_newer_work')
      } finally {
        if (settled && !moved && sameHost()) {
          rec.rollback()
        }
      }
    })
    return committed ?? stop('person_or_newer_work')
  } catch (error) {
    if (error !== superseded && error !== onw.SWITCH_BOUNDED_TIMEOUT) {
      throw error
    }
    return stop(error === onw.SWITCH_BOUNDED_TIMEOUT ? 'timeout' : 'person_or_newer_work')
  }
}
