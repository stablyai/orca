import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { sharedModelFallback } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  restoreAutomaticAccountSwitchProviderMap,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import {
  readPausedAccountIds,
  samePausedAccountIds
} from '../../../shared/settings/paused-accounts'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { hostCooldownAccountKey, selectNextHostAccount } from './next-account-resolution'
import { hostSelectionId } from './host-account-mutation-queue'
import {
  automaticSwitchResult,
  type AutomaticAccountSwitchCut,
  type AutomaticAccountSwitchResult
} from './automatic-switch-adapter'

export type { AutomaticAccountSwitchCut }
export type AutomaticAccountSwitchRequest = {
  provider: OrderedAccountProvider
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}
export type AccountSwitchSettings = ReturnType<RuntimeStore['getSettings']> &
  Pick<
    AutomaticAccountSwitchSettings,
    'automaticAccountSwitching' | 'accountCooldowns' | 'automaticAccountSwitchHandledCuts'
  > &
  Partial<Pick<GlobalSettings, 'httpProxyUrl' | 'httpProxyBypassRules' | 'pausedAccounts'>>
export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts'
>
export type ManagedAccountLane = {
  provider: OrderedAccountProvider
  accounts: (
    settings: AccountSwitchSettings
  ) => readonly (ClaudeManagedAccount | CodexManagedAccount)[] | undefined
  hostId: (settings: AccountSwitchSettings) => string | null
}
export const MANAGED_ACCOUNT_LANES: Record<OrderedAccountProvider, ManagedAccountLane> = {
  claude: {
    provider: 'claude',
    accounts: (settings) => settings.claudeManagedAccounts,
    hostId: (settings) => hostSelectionId('claude', settings)
  },
  codex: {
    provider: 'codex',
    accounts: (settings) => settings.codexManagedAccounts,
    hostId: (settings) => hostSelectionId('codex', settings)
  }
}
type Deps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  transcript: (
    record: AgentSessionRecord,
    env: NodeJS.ProcessEnv,
    assertCurrent: () => void
  ) => Promise<string | undefined>
  canPrepare: () => boolean
  /** The model a chat may continue on when no account has room for its own; absent: it waits. */
  fallbackModel?: (record: AgentSessionRecord) => string | undefined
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

export function sameAutomaticSwitchSettings(
  provider: AutomaticAccountSwitchProvider,
  before: AccountSwitchSettings,
  latest: AccountSwitchSettings,
  lane?: ManagedAccountLane
): boolean {
  if (before === latest) {
    return true
  }
  const shared =
    latest.automaticAccountSwitching === before.automaticAccountSwitching &&
    automaticAccountSwitchAfter(latest, provider) ===
      automaticAccountSwitchAfter(before, provider) &&
    latest.accountCooldowns?.[provider] === before.accountCooldowns?.[provider] &&
    latest.automaticAccountSwitchHandledCuts?.[provider] ===
      before.automaticAccountSwitchHandledCuts?.[provider] &&
    samePausedAccountIds(latest.pausedAccounts?.[provider], before.pausedAccounts?.[provider]) &&
    latest.providerAccountTiers?.[provider] === before.providerAccountTiers?.[provider] &&
    latest.reserveAllowed?.[provider] === before.reserveAllowed?.[provider] &&
    latest.agentDefaultEnv?.[provider] === before.agentDefaultEnv?.[provider] &&
    latest.httpProxyUrl === before.httpProxyUrl &&
    latest.httpProxyBypassRules === before.httpProxyBypassRules
  if (!shared || !lane) {
    return shared
  }
  return (
    lane.hostId(latest) === lane.hostId(before) &&
    lane.accounts(latest) === lane.accounts(before) &&
    latest.providerAccountOrder?.[lane.provider] === before.providerAccountOrder?.[lane.provider]
  )
}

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
  if (!accounts.some((account) => account.id !== id && !paused.has(account.id))) {
    return
  }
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
  const launch = await deps.launchHome(pending[0].record)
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
  if (claude && CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim())) {
    return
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
  const affectedChats: { record: AgentSessionRecord; transcriptPath?: string }[] = []
  try {
    for (const { record } of affected) {
      assertCurrent()
      const transcriptPath = await deps.transcript(record, launchEnv, assertCurrent)
      affectedChats.push({ record, transcriptPath })
      if (!transcriptPath) {
        return
      }
    }
    const modelFallback = sharedModelFallback(provider, affected, deps.fallbackModel)
    const candidate = await selectNextHostAccount({
      provider,
      settings: deps.settings(),
      observations: deps.rateLimits?.cachedAccountUsage(provider, true),
      cooldowns: settings.accountCooldowns?.[provider],
      launchEnv,
      activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
      affectedChats,
      fallbackModel: modelFallback?.to,
      now,
      assertCurrent
    })
    if (!candidate || !preparing()) {
      return
    }
    const sourceKey = hostCooldownAccountKey(provider, id, covered)
    const resetAt = affected.reduce(
      (latest, entry) => Math.max(latest, cutCooldownResetAt(entry.cut, now)),
      0
    )
    const handledIds = affected.map((entry) => automaticSwitchCutIdentity(entry.id, entry.cut))
    return await commitAtCut(trigger, async () => {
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
            const latest = deps.settings()
            if (latest.accountCooldowns?.[provider] === recorded.accountCooldowns?.[provider]) {
              deps.saveState({
                accountCooldowns: restoreAutomaticAccountSwitchProviderMap(
                  latest.accountCooldowns,
                  provider,
                  before.accountCooldowns?.[provider]
                ),
                automaticAccountSwitchHandledCuts: restoreAutomaticAccountSwitchProviderMap(
                  latest.automaticAccountSwitchHandledCuts,
                  provider,
                  before.automaticAccountSwitchHandledCuts?.[provider]
                )
              })
            }
          }
        })
        moved = selected?.activeAccountId === candidate.id
        return moved ? automaticSwitchResult(trigger, candidate, modelFallback) : undefined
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
  } catch (error) {
    if (error === superseded) {
      return
    }
    throw error
  }
}
