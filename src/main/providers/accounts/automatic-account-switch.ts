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
import { rateLimitShowsRoom } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/automatic-account-switching'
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
import { resolveNextAccountForHost, type RecoverySettings } from './next-account-resolution'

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
  to: string
}

type Deps = {
  settings: () => RecoverySettings &
    AutomaticAccountSwitchSettings &
    Partial<
      Pick<
        GlobalSettings,
        | 'activeClaudeManagedAccountId'
        | 'activeClaudeManagedAccountIdsByRuntime'
        | 'activeCodexManagedAccountId'
        | 'activeCodexManagedAccountIdsByRuntime'
      >
    >
  saveHistory: (history: GlobalSettings['automaticAccountSwitchHistory']) => void
  rateLimits: Pick<RateLimitService, 'usageReading' | 'cachedAccountUsage'>
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  accountUsage: (home: AgentSessionAccountHome) => Promise<UsageLimitAccountScope | undefined>
  transcript: (record: AgentSessionRecord, env: NodeJS.ProcessEnv) => Promise<string | undefined>
  canPrepare: () => boolean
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
    !deps.canPrepare() ||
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
  const launchEnv = deps.launchEnv()
  const active = accounts.find((account) => account.id === id)
  const router = claude ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await claudeRecoveryLogin(router, launchEnv)(active)).covered
      : false
  const activeSlot = { accountId: covered ? null : id, runtime: 'host' as const, wslDistro: null }
  const stillExhausted = () =>
    deps.rateLimits.usageReading(provider) === reading &&
    deps.now() - reading.updatedAt <= STALE_THRESHOLD_MS &&
    subscriptionSpentUntil(reading, undefined, deps.now()) !== undefined
  const current = () => deps.settings() === settings && isCurrent(trigger) && stillExhausted()
  const preparing = () => deps.canPrepare() && current()
  const observations = deps.rateLimits.cachedAccountUsage(provider)
  if (
    !isSameUsageSlot(slot, activeSlot) ||
    getObservedAccountUsage(observations, activeSlot) !== reading ||
    scope?.account?.read() !== reading ||
    (id !== null && !active) ||
    (active && 'managedHomePath' in active && !(await hasCodexSubscription(active))) ||
    !preparing()
  ) {
    return
  }
  const affectedChats: { record: AgentSessionRecord; transcriptPath?: string }[] = []
  for (const { record } of affected) {
    if (!preparing()) {
      return
    }
    const transcriptPath = await deps.transcript(record, launchEnv)
    if (!transcriptPath) {
      break
    }
    affectedChats.push({ record, transcriptPath })
  }
  if (!preparing()) {
    return
  }
  const slotFor = (accountId: string | null) => ({
    accountId,
    runtime: 'host' as const,
    wslDistro: null
  })
  const rosterIds = new Set(accounts.map((account) => account.id))
  const holds = settings.automaticAccountSwitchHistory?.[provider]
  const advances = (holds?.advances ?? []).filter((hold) => {
    if (hold.accountId !== null && !rosterIds.has(hold.accountId)) {
      return false
    }
    if (hold.spentUntil !== null) {
      return hold.spentUntil > now
    }
    const latest = getObservedAccountUsage(observations, slotFor(hold.accountId))
    return !(
      latest?.status === 'ok' &&
      latest.updatedAt > (hold.exhaustedAt ?? holds?.through ?? now) &&
      now - latest.updatedAt <= STALE_THRESHOLD_MS &&
      !latest.extraUsage?.enabled &&
      rateLimitShowsRoom(latest)
    )
  })
  const choice =
    affectedChats.length !== affected.length
      ? { kind: 'blocked' as const }
      : await resolveNextAccountForHost(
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
  if (!choice || !preparing()) {
    return
  }
  const through = affected.reduce(
    (latest, { cut }) => Math.max(latest, cut.turnEndedAt),
    trigger.cut.turnEndedAt
  )
  const remember = (advance?: AccountOrderAdvance) => {
    const history = deps.settings().automaticAccountSwitchHistory
    deps.saveHistory({
      ...history,
      [provider]: {
        through,
        advances: advance ? [...advances, { ...advance, exhaustedAt: reading.updatedAt }] : advances
      }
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
    const destinationSlot = slotFor(destinationId)
    const destination = getObservedAccountUsage(observations, destinationSlot)
    let attempted = false
    try {
      const selected = await deps.select(choice.id, (stillIdle) => {
        const latest = deps.rateLimits.cachedAccountUsage(provider)
        if (
          !stillIdle() ||
          !current() ||
          getObservedAccountUsage(latest, activeSlot) !== reading ||
          getObservedAccountUsage(latest, destinationSlot) !== destination ||
          !destination ||
          deps.now() - destination.updatedAt > STALE_THRESHOLD_MS
        ) {
          throw superseded
        }
        // The selected account must never reach disk without the hold that prevents bouncing.
        remember(choice.advance)
        attempted = true
      })
      if (selected?.activeAccountId !== choice.id) {
        return
      }
      const to =
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, choice.id) ??
        accounts.find((account) => account.id === choice.id)?.email ??
        'the selected account'
      return { cuts: affected, to }
    } catch (error) {
      if (error === superseded) {
        return
      }
      if (!attempted && current()) {
        remember()
      }
      throw error
    }
  })
}
