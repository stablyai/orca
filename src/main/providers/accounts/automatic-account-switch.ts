import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import {
  subscriptionSpentUntil,
  type AccountOrderAdvance
} from '../../../shared/agent-accounts/next-account-in-order'
import {
  getObservedAccountUsage,
  isSameUsageSlot
} from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { automaticAccountSwitchAfter } from '../../../shared/settings/automatic-account-switching'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { UsageLimitAccountScope } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-scope'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'
import { resolveNextAccountForHost } from './next-account-resolution'

export type AutomaticAccountSwitchCut = {
  id: string
  record: AgentSessionRecord
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
}

export type AutomaticAccountSwitchRequest = {
  provider: OrderedAccountProvider
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchResult = {
  cuts: readonly AutomaticAccountSwitchCut[]
  from: string
  to: string
}

type Deps = {
  settings: () => Partial<
    Pick<
      GlobalSettings,
      | 'automaticAccountSwitching'
      | 'automaticAccountSwitchHistory'
      | 'claudeManagedAccounts'
      | 'codexManagedAccounts'
      | 'activeClaudeManagedAccountId'
      | 'activeClaudeManagedAccountIdsByRuntime'
      | 'activeCodexManagedAccountId'
      | 'activeCodexManagedAccountIdsByRuntime'
      | 'providerAccountOrder'
      | 'managedAccountDisplayNames'
    >
  >
  saveHistory: (history: GlobalSettings['automaticAccountSwitchHistory']) => void
  rateLimits: Pick<RateLimitService, 'usageReading' | 'cachedAccountUsage'>
  launchEnv: () => Promise<NodeJS.ProcessEnv>
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  accountUsage: (home: AgentSessionAccountHome) => Promise<UsageLimitAccountScope | undefined>
  transcript: (record: AgentSessionRecord, env: NodeJS.ProcessEnv) => Promise<string | undefined>
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}

const superseded = new Error('Automatic account switch superseded')

export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchResult | undefined> {
  const settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, provider)
  const reading = deps.rateLimits.usageReading(provider)
  const slot = reading?.usageMetadata?.readingAccount
  if (
    after >= now ||
    !reading ||
    slot?.runtime !== 'host' ||
    !Number.isFinite(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS ||
    subscriptionSpentUntil(reading, undefined, now) === undefined
  ) {
    return
  }
  const claude = provider === 'claude'
  const id = (
    claude ? normalizeClaudeRuntimeSelection(settings) : normalizeCodexRuntimeSelection(settings)
  ).host
  const accounts = (claude ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  if (!accounts.some((account) => account.id !== id)) {
    return
  }
  const pending = cuts.filter(({ cut }) => cut.turnEndedAt > after && cut.turnEndedAt <= now)
  if (!pending.length) {
    return
  }
  const launch = await deps.launchHome(pending[0].record)
  const home = agentSessionAccountHomePath(launch)
  if (!launch || !home) {
    return
  }
  const affected = pending.filter(
    (candidate) => sameAccountHome(candidate.home, launch) && isCurrent(candidate)
  )
  const trigger = affected[0]
  if (!trigger) {
    return
  }
  const scope = await deps.accountUsage(launch)
  const launchEnv = await deps.launchEnv()
  const active = accounts.find((account) => account.id === id)
  const router = claude ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await claudeRecoveryLogin(router, launchEnv)(active)).covered
      : false
  const activeSlot = { accountId: covered ? null : id, runtime: 'host' as const, wslDistro: null }
  const stillExhausted = () =>
    deps.rateLimits.usageReading(provider) === reading &&
    getObservedAccountUsage(deps.rateLimits.cachedAccountUsage(provider), activeSlot) === reading &&
    deps.now() - reading.updatedAt <= STALE_THRESHOLD_MS &&
    subscriptionSpentUntil(reading, undefined, deps.now()) !== undefined
  const current = () => deps.settings() === settings && isCurrent(trigger) && stillExhausted()
  if (
    !isSameUsageSlot(slot, activeSlot) ||
    scope?.account?.read() !== reading ||
    (id !== null && !active) ||
    (active && 'managedHomePath' in active && !(await hasCodexSubscription(active))) ||
    !current()
  ) {
    return
  }
  const affectedChats: { record: AgentSessionRecord; transcriptPath?: string }[] = []
  for (const { record } of affected) {
    affectedChats.push({ record, transcriptPath: await deps.transcript(record, launchEnv) })
  }
  if (!current()) {
    return
  }
  const holds = settings.automaticAccountSwitchHistory?.[provider]?.advances ?? []
  const advances = holds.filter(
    (hold) =>
      (hold.accountId === null || accounts.some((account) => account.id === hold.accountId)) &&
      (hold.spentUntil === null || hold.spentUntil > now)
  )
  const choice = await resolveNextAccountForHost(
    {
      provider,
      launchEnv,
      activeAccount: { id, home, coveredBySystemDefault: covered },
      affectedChats,
      advances,
      subscriptionOnly: true
    },
    { settings: deps.settings, rateLimits: deps.rateLimits, now }
  )
  if (!choice || !current()) {
    return
  }
  const destinationReading = (accountId: string | null) =>
    getObservedAccountUsage(deps.rateLimits.cachedAccountUsage(provider), {
      accountId,
      runtime: 'host',
      wslDistro: null
    })
  const through = affected.reduce(
    (latest, { cut }) => Math.max(latest, cut.turnEndedAt),
    trigger.cut.turnEndedAt
  )
  const remember = (advance?: AccountOrderAdvance) => {
    const history = deps.settings().automaticAccountSwitchHistory
    deps.saveHistory({
      ...history,
      [provider]: { through, advances: advance ? [...advances, advance] : advances }
    })
  }
  return commitAtCut(trigger, async () => {
    if (!current()) {
      return
    }
    if (choice.kind !== 'account') {
      remember()
      return
    }
    const destinationId = choice.destinationQuotaId === null ? null : choice.id
    const destination = destinationReading(destinationId)
    let attempted = false
    try {
      const selected = await deps.select(choice.id, (stillIdle) => {
        if (
          !stillIdle() ||
          !current() ||
          destinationReading(destinationId) !== destination ||
          destination?.extraUsage?.enabled ||
          subscriptionSpentUntil(destination, undefined, deps.now()) !== undefined
        ) {
          throw superseded
        }
        // Consume the settled event before the selection writes, even if the provider refuses.
        remember()
        attempted = true
      })
      if (selected?.activeAccountId !== choice.id) {
        return
      }
      remember(choice.advance)
      const label = (accountId: string | null) =>
        accountId === null
          ? 'System default'
          : (getManagedAccountDisplayName(
              settings.managedAccountDisplayNames,
              provider,
              accountId
            ) ??
            accounts.find((account) => account.id === accountId)?.email ??
            'the selected account')
      return { cuts: affected, from: label(id), to: label(choice.id) }
    } catch (error) {
      if (error !== superseded) {
        if (!attempted && current()) {
          remember()
        }
        throw error
      }
      return undefined
    }
  })
}
