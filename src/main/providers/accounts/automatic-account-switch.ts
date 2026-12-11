import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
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
  collectRecoveryHistorySubjects,
  hasClaudeNonSubscriptionSettingsEnv,
  type RecoveryTranscriptReader
} from './account-recovery-history'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { hostCooldownAccountKey, resolveNextHostAccountLogged } from './next-account-resolution'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import { automaticSwitchOutMarker } from './automatic-switch-onward'
import {
  filterManagedSwitchCuts,
  markManagedOnwardSignedOut,
  onwardSwitchMeta
} from './automatic-switch-onward-cuts'
import {
  otherHostAccountsSkipReason,
  persistRejectedSwitchAccounts,
  recordHandledSwitchCuts,
  restoreAutomaticSwitchStatePatch,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type ManagedAccountLane
} from './automatic-switch-reason'
import { isPinnedClaudeChat } from '../../claude-accounts/profiles/routing/claude-account-pins'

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
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}
const superseded = new Error('Automatic account switch superseded')

type CutKey = Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'>
export const automaticSwitchCutIdentity = (id: string, cut: CutKey): string =>
  `${id}:${usageLimitContinueIdentity(cut)}`

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return
  }
  const id = deps.lane.hostId(settings)
  let accounts = deps.lane.accounts(settings) ?? []
  let paused = readPausedAccountIds(settings, provider)
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  const { onward, pending } = filterManagedSwitchCuts(
    cuts,
    after,
    now,
    id,
    accounts.length,
    handled,
    (c) => automaticSwitchCutIdentity(c.id, c.cut),
    cutCooldownResetAt,
    isCurrent
  )
  const first = pending[0]
  const firstHome = first?.record ? deps.launchHome(first.record) : first && deps.hostLaunchHome?.()
  const launch = (await firstHome) ?? null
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
    (id !== null && !active) ||
    (provider === 'claude' &&
      (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim()) ||
        (await hasClaudeNonSubscriptionSettingsEnv(launch.path))))
  ) {
    return
  }
  const cutIdOf = (e: AutomaticAccountSwitchCut) => automaticSwitchCutIdentity(e.id, e.cut)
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
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await claudeRecoveryLogin(router, launchEnv)(active)).covered
      : false
  const current = () =>
    sameAutomaticSwitchSettings(provider, settings, deps.settings(), deps.lane) &&
    isCurrent(trigger) &&
    // A batched chat pinned to a bot's account since collection must not shape this switch.
    !affected.some((c) => isPinnedClaudeChat(c.record))
  const preparing = () => deps.canPrepare() && current()
  const assertCurrent = () => {
    if (!preparing()) {
      throw superseded
    }
  }
  try {
    const affectedChats = await collectRecoveryHistorySubjects(
      affected,
      deps.transcript,
      launchEnv,
      assertCurrent,
      provider === 'codex' ? settings : undefined
    )
    if (!affectedChats) {
      return reasonResult('history-cannot-move')
    }
    const next = await resolveNextHostAccountLogged({
      provider,
      settings: deps.settings(),
      observations: deps.rateLimits?.cachedAccountUsage(provider, true),
      cooldowns: settings.accountCooldowns?.[provider],
      launchEnv,
      activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
      affectedChats,
      now,
      assertCurrent,
      verifyAccount: deps.rateLimits
        ? (aid, la) => deps.rateLimits!.verifyAccountForSwitch(provider, aid, la)
        : undefined,
      liveAccountHomes: deps.liveAccountHomes?.()
    })
    if (!preparing()) {
      return
    }
    const handledIds = affected.map((entry) =>
      onward && id !== null ? automaticSwitchOutMarker(cutIdOf(entry), id) : cutIdOf(entry)
    )
    if ('reason' in next) {
      await persistRejectedSwitchAccounts(next.rejected, deps.markSignedOut)
      if (!onward && (next.reason === 'could-not-check' || next.couldNotCheck)) {
        deps.saveState(recordHandledSwitchCuts(deps.settings(), provider, handledIds))
      }
      return reasonResult(next.reason)
    }
    const sourceKey = onward ? undefined : hostCooldownAccountKey(provider, id, covered)
    const resetAt = onward ? 0 : Math.max(0, ...affected.map((e) => cutCooldownResetAt(e.cut, now)))
    const outcome = await commitAtCut(trigger, async () => {
      if (!current()) {
        return
      }
      let rollback: (() => void) | undefined
      let moved = false
      try {
        const selected = await deps.select(next.candidate.id, (stillIdle) => {
          const nowAtCommit = deps.now()
          if (!stillIdle() || !current() || (!onward && resetAt <= nowAtCommit)) {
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
        moved = selected?.activeAccountId === next.candidate.id
        return moved
          ? {
              ...trigger,
              ...(onwardFrom ? { movedFrom: onwardFrom } : {}),
              movedTo: next.candidate.label,
              ...(onwardHop !== undefined ? { hop: onwardHop } : {}),
              handled: affected
            }
          : undefined
      } catch (error) {
        if (error !== superseded) {
          throw error
        }
        return undefined
      } finally {
        if (!moved && deps.lane.hostId(deps.settings()) === id) {
          rollback?.()
        }
      }
    })
    await persistRejectedSwitchAccounts(next.rejected, deps.markSignedOut)
    return outcome
  } catch (error) {
    if (error !== superseded) {
      throw error
    }
    return undefined
  }
}
