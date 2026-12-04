import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import {
  subscriptionSpentUntil,
  type AccountOrderAdvance
} from '../../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { rateLimitShowsRoom } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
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
export type RunAutomaticAccountSwitch = (
  request: AutomaticAccountSwitchRequest
) => Promise<AutomaticAccountSwitchCut | undefined>
export type AccountSwitchSettings = ReturnType<RuntimeStore['getSettings']> &
  Pick<GlobalSettings, 'automaticAccountSwitching' | 'automaticAccountSwitchHistory'>
type Deps = {
  settings: () => AccountSwitchSettings
  saveHistory: (history: GlobalSettings['automaticAccountSwitchHistory']) => void
  rateLimits: Pick<RateLimitService, 'usageReading' | 'cachedAccountUsage'>
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  accountUsage: (home: AgentSessionAccountHome) => Promise<UsageLimitAccountScope | undefined>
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
export async function switchAccountAfterLimit(
  { provider, cuts, isCurrent, commitAtCut }: AutomaticAccountSwitchRequest,
  deps: Deps
): Promise<AutomaticAccountSwitchCut | undefined> {
  const settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, provider)
  if (after >= now || !deps.canPrepare()) {
    return
  }
  const reading = deps.rateLimits.usageReading(provider)
  const slot = reading?.usageMetadata?.readingAccount
  if (
    !reading ||
    slot?.runtime !== 'host' ||
    !(reading.updatedAt >= now - STALE_THRESHOLD_MS && reading.updatedAt <= now) ||
    subscriptionSpentUntil(reading, undefined, now) === undefined
  ) {
    return
  }
  const claude = provider === 'claude'
  const selection = claude ? normalizeClaudeRuntimeSelection : normalizeCodexRuntimeSelection
  const id = selection(settings).host
  const accounts = (claude ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  if (!accounts.some((account) => account.id !== id)) {
    return
  }
  const pending = cuts.filter(
    (candidate) =>
      candidate.cut.turnEndedAt > after && candidate.cut.turnEndedAt <= now && isCurrent(candidate)
  )
  if (!pending.length) {
    return
  }
  const launch = await deps.launchHome(pending[0].record)
  if (deps.settings() !== settings || !launch || !isLegacyAgentSessionAccountHome(launch)) {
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
  if (deps.settings() !== settings || !isCurrent(trigger)) {
    return
  }
  const launchEnv = deps.launchEnv()
  const active = accounts.find((account) => account.id === id)
  const router = claude ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await claudeRecoveryLogin(router, launchEnv)(active)).covered
      : false
  const slotFor = (accountId: string | null) => ({
    accountId,
    runtime: 'host' as const,
    wslDistro: null
  })
  const activeSlot = slotFor(covered ? null : id)
  const current = () =>
    deps.settings() === settings &&
    isCurrent(trigger) &&
    deps.rateLimits.usageReading(provider) === reading &&
    deps.now() - reading.updatedAt <= STALE_THRESHOLD_MS &&
    subscriptionSpentUntil(reading, undefined, deps.now()) !== undefined
  const preparing = () => deps.canPrepare() && current()
  const assertCurrent = () => {
    if (!preparing()) {
      throw superseded
    }
  }
  const observations = deps.rateLimits.cachedAccountUsage(provider, true)
  if (
    slot.accountId !== activeSlot.accountId ||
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
    const transcriptPath = await deps.transcript(record, launchEnv, assertCurrent)
    affectedChats.push({ record, transcriptPath })
    if (!transcriptPath) {
      break
    }
  }
  if (!preparing()) {
    return
  }
  const rosterIds = new Set(accounts.map((account) => account.id))
  const holds = settings.automaticAccountSwitchHistory?.[provider]
  const advances = (holds?.advances ?? []).filter((hold) => {
    if (hold.accountId !== null && !rosterIds.has(hold.accountId)) {
      return false
    }
    if (hold.spentUntil !== null) {
      return hold.spentUntil > now
    }
    if (hold.accountId === activeSlot.accountId) {
      // A genuinely newer cut on the held account followed a manual return to it.
      return false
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
  const choice = await resolveNextAccountForHost(
    {
      provider,
      launchEnv,
      activeAccount: { id, home: launch.path, coveredBySystemDefault: covered },
      affectedChats,
      advances,
      assertCurrent
    },
    { settings: deps.settings, rateLimits: deps.rateLimits, now }
  )
  if (!choice || !preparing()) {
    return
  }
  const through = affected.reduce((latest, { cut }) => Math.max(latest, cut.turnEndedAt), 0)
  const remember = (advance: AccountOrderAdvance) => {
    const history = deps.settings().automaticAccountSwitchHistory
    const recorded = {
      ...history?.[provider],
      through,
      advances: [...advances, { ...advance, exhaustedAt: reading.updatedAt }]
    }
    deps.saveHistory({ ...history, [provider]: recorded })
    return () => {
      const currentHistory = deps.settings().automaticAccountSwitchHistory
      if (currentHistory?.[provider] === recorded) {
        deps.saveHistory({ ...currentHistory, [provider]: history?.[provider] })
      }
    }
  }
  return commitAtCut(trigger, async () => {
    if (!current() || choice.kind !== 'account') {
      return
    }
    const destinationSlot = slotFor(choice.destinationQuotaId === null ? null : choice.id)
    const destination = getObservedAccountUsage(observations, destinationSlot)
    let rollback: (() => void) | undefined
    let moved = false
    try {
      const selected = await deps.select(choice.id, (stillIdle) => {
        const latest = deps.rateLimits.cachedAccountUsage(provider, true)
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
        rollback = remember(choice.advance)
      })
      moved = selected?.activeAccountId === choice.id
      return moved ? trigger : undefined
    } catch (error) {
      if (error === superseded) {
        return
      }
      throw error
    } finally {
      if (!moved && selection(deps.settings()).host === id) {
        rollback?.()
      }
    }
  })
}
