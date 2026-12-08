import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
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
  hasClaudeNonSubscriptionSettingsEnv,
  type RecoveryHistorySubject
} from './account-recovery-history'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { hostCooldownAccountKey, resolveNextHostAccount } from './next-account-resolution'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import {
  otherHostAccountsSkipReason,
  persistRejectedSwitchAccounts,
  recordHandledSwitchCuts,
  restoreAutomaticSwitchStatePatch,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type ManagedAccountLane
} from './automatic-switch-reason'

export { sameAutomaticSwitchSettings, type AccountSwitchSettings, type ManagedAccountLane }

export type { AutomaticAccountSwitchCut }
export type AutomaticAccountSwitchRequest = {
  provider: OrderedAccountProvider
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}
export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts'
>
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
type Deps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage' | 'verifyAccountForSwitch'> | null
  liveAccountHomes?: () => readonly string[]
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: (
    record: AgentSessionRecord,
    env: NodeJS.ProcessEnv,
    assertCurrent: () => void
  ) => Promise<string | undefined>
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}
const superseded = new Error('Automatic account switch superseded')

export const automaticSwitchCutIdentity = (
  id: string,
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => `${id}:${usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  const settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return
  }
  const claude = provider === 'claude'
  const id = deps.lane.hostId(settings)
  const accounts = deps.lane.accounts(settings) ?? []
  const paused = readPausedAccountIds(settings, provider)
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  const pending = cuts.filter(
    (candidate) =>
      candidate.cut.chain === 0 &&
      candidate.cut.turnEndedAt > after &&
      candidate.cut.turnEndedAt <= now &&
      cutCooldownResetAt(candidate.cut, now) > now &&
      (candidate.launchedAccountId === undefined || candidate.launchedAccountId === id) &&
      !handled.has(automaticSwitchCutIdentity(candidate.id, candidate.cut)) &&
      isCurrent(candidate)
  )
  if (!pending.length) {
    return
  }
  const launch = pending[0].record
    ? await deps.launchHome(pending[0].record)
    : ((await deps.hostLaunchHome?.()) ?? null)
  if (
    !sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane) ||
    !launch ||
    !isLegacyAgentSessionAccountHome(launch)
  ) {
    return
  }
  const affected = pending.filter(
    (candidate) => sameAccountHome(candidate.home, launch) && isCurrent(candidate)
  )
  const trigger = affected[0]
  if (!trigger) {
    return
  }
  const active = accounts.find((account) => account.id === id)
  if (id !== null && !active) {
    return
  }
  const launchEnv = deps.launchEnv()
  if (
    claude &&
    (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim()) ||
      (await hasClaudeNonSubscriptionSettingsEnv(launch.path)))
  ) {
    return
  }
  const otherReason = otherHostAccountsSkipReason(accounts, id, paused)
  if (otherReason) {
    return { reasons: affected.map((cut) => ({ cut, reason: otherReason })) }
  }
  const router = claude ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await claudeRecoveryLogin(router, launchEnv)(active)).covered
      : false
  const current = () =>
    sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane) &&
    isCurrent(trigger)
  const preparing = () => deps.canPrepare() && current()
  const assertCurrent = () => {
    if (!preparing()) {
      throw superseded
    }
  }
  if (!preparing()) {
    return
  }
  const affectedChats: RecoveryHistorySubject[] = []
  try {
    for (const entry of affected) {
      assertCurrent()
      if (entry.record) {
        const transcriptPath = await deps.transcript(entry.record, launchEnv, assertCurrent)
        affectedChats.push({ record: entry.record, transcriptPath })
        if (!transcriptPath) {
          return { reasons: affected.map((cut) => ({ cut, reason: 'history-cannot-move' })) }
        }
      } else if (entry.subject?.kind === 'terminal' && entry.subject.resumes) {
        affectedChats.push({
          accountHome: entry.home,
          transcriptPath: entry.subject.transcriptPath,
          ...(entry.subject.model ? { model: entry.subject.model } : {})
        })
      }
    }
    const { rateLimits } = deps
    const next = await resolveNextHostAccount({
      provider,
      settings: deps.settings(),
      observations: rateLimits?.cachedAccountUsage(provider, true),
      cooldowns: settings.accountCooldowns?.[provider],
      launchEnv,
      activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
      affectedChats,
      now,
      assertCurrent,
      verifyAccount: rateLimits
        ? (accountId, lastAuth) => rateLimits.verifyAccountForSwitch(provider, accountId, lastAuth)
        : undefined,
      liveAccountHomes: deps.liveAccountHomes?.()
    })
    if (!preparing()) {
      return
    }
    const handledIds = affected.map((entry) => automaticSwitchCutIdentity(entry.id, entry.cut))
    if ('reason' in next) {
      await persistRejectedSwitchAccounts(next.rejected, deps.markSignedOut)
      if (next.reason === 'could-not-check' || next.couldNotCheck) {
        deps.saveState(recordHandledSwitchCuts(deps.settings(), provider, handledIds))
      }
      return { reasons: affected.map((cut) => ({ cut, reason: next.reason })) }
    }
    const { candidate } = next
    const sourceKey = hostCooldownAccountKey(provider, id, covered)
    const resetAt = affected.reduce(
      (latest, entry) => Math.max(latest, cutCooldownResetAt(entry.cut, now)),
      0
    )
    const outcome = await commitAtCut(trigger, async () => {
      if (!current()) {
        return
      }
      let rollback: (() => void) | undefined
      let moved = false
      try {
        const selected = await deps.select(candidate.id, (stillIdle) => {
          const nowAtCommit = deps.now()
          if (!stillIdle() || !current() || resetAt <= nowAtCommit) {
            throw superseded
          }
          const before = deps.settings()
          const recorded = nextAutomaticAccountSwitchState(
            before,
            provider,
            sourceKey,
            resetAt,
            handledIds,
            nowAtCommit
          )
          deps.saveState(recorded)
          rollback = () => {
            const patch = restoreAutomaticSwitchStatePatch(
              deps.settings(),
              before,
              recorded,
              provider
            )
            if (patch) {
              deps.saveState(patch)
            }
          }
        })
        moved = selected?.activeAccountId === candidate.id
        return moved ? { ...trigger, movedTo: candidate.label, handled: affected } : undefined
      } catch (error) {
        if (error === superseded) {
          return
        }
        throw error
      } finally {
        if (!moved && deps.lane.hostId(deps.settings()) === id) {
          rollback?.()
        }
      }
    })
    await persistRejectedSwitchAccounts(next.rejected, deps.markSignedOut)
    return outcome
  } catch (error) {
    if (error === superseded) {
      return
    }
    throw error
  }
}
