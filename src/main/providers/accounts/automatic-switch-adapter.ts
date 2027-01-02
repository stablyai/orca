import type {
  AutomaticAccountSwitchAttemptProps,
  TerminalHoldReason,
  AutomaticAccountSwitchCooldownRoom,
  AutomaticAccountSwitchReason
} from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import type { LocalCooldown } from '#shared/settings/account-fallback-cooldowns'
import type { AccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AutomaticAccountSwitchSkipReason,
  ManagedAccountLane
} from './automatic-switch-reason'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  HostUsageLimitCut,
  HostUsageLimitOnwardCause,
  NoSubscriptionStop
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  createProviderRecoveryCheck,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '#shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import type { CodexModelCache } from './codex-model-catalog'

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

export const agyCutAccount = ({
  record,
  cut,
  launchedAccountId,
  sourceProof
}: AutomaticAccountSwitchCut) => {
  if (sourceProof?.kind === 'unknown') {
    return undefined
  }
  if (!record) {
    return launchedAccountId
  }
  const launch = usageLimitCutLaunch(record, cut.fence, cut.launchAccount)
  return launch.route === 'unknown' ? undefined : launch.accountId
}

export const isProvenChargeCut = (cut: Pick<AutomaticAccountSwitchCut, 'sourceProof'>): boolean =>
  cut.sourceProof === undefined ||
  cut.sourceProof.kind === 'managed' ||
  cut.sourceProof.kind === 'system'

export function switchCutMatchesSelection(cut: AutomaticAccountSwitchCut, id: string | null) {
  const { sourceProof, launchedAccountId } = cut
  return sourceProof?.kind === 'managed'
    ? sourceProof.accountId === id
    : launchedAccountId === undefined ||
        (sourceProof?.kind !== 'system' && launchedAccountId === id)
}

export const renewals = (handled: ReadonlySet<string>) =>
  [...handled].filter((id) => id.startsWith('renewed:'))

// The same reset can be replayed by another stopped chat, even after a restart.
export function cutMarks(
  p: Parameters<typeof codec.cooldownUpdatesFromCut>[0],
  payer: codec.CooldownPayer,
  cut: Parameters<typeof codec.cooldownUpdatesFromCut>[2],
  now: number,
  renewed: readonly string[]
) {
  const updates = codec.cooldownUpdatesFromCut(p, payer, cut, now)
  for (const id of renewed) {
    const [, at, key, until] = /^renewed:(\d+):(v1:.+):(\d+)$/.exec(id) ?? []
    const end = updates.explicit[key] ?? updates.guessed[key]
    if (cut.turnEndedAt < Number(at) && end <= Number(until)) {
      delete updates.explicit[key]
      delete updates.guessed[key]
      delete updates.refusedAt[key]
    }
  }
  return updates
}

export function provenManagedSwitchCooldown(
  provider: OrderedAccountProvider,
  affected: readonly AutomaticAccountSwitchCut[],
  handled: ReadonlySet<string>,
  onward: boolean,
  now: number,
  sourcePayer: () => codec.CooldownPayer | undefined,
  recovery?: {
    rateLimits?: Pick<RateLimitService, 'cachedAccountUsage'> | null
    hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  }
): codec.CooldownUpdates & { resetAt: number } {
  if (onward) {
    return { ...codec.emptyCooldownUpdates(), resetAt: 0 }
  }
  const local = affected.filter((c) => !c.spentHost)
  const proven = local.filter(isProvenChargeCut)
  const resetSource = proven.length > 0 ? proven : local
  const hasEx = (e: AutomaticAccountSwitchCut) =>
    e.cut.resetsAt !== undefined || Boolean(e.cut.blockers?.some((b) => b.resetsAt !== undefined))
  const ex = resetSource.filter(hasEx)
  const ds = ex.length > 0 ? ex : resetSource
  const acc = codec.emptyCooldownUpdates()
  const renewed = renewals(handled)
  const fallback = proven.length ? sourcePayer() : undefined
  for (const entry of proven) {
    const payer = entry.sourceProof?.kind === 'system' ? ({ kind: 'system' } as const) : fallback
    if (payer) {
      codec.mergeCooldownUpdates(acc, cutMarks(provider, payer, entry.cut, now, renewed))
    }
  }
  const ge = recovery ? Object.entries(acc.guessed) : []
  if (ge.length > 0 && recovery) {
    const obs = recovery.rateLimits?.cachedAccountUsage(provider, true)
    const rec = createProviderRecoveryCheck(provider, obs, now, recovery.hasRecoveredAfter)
    ge.forEach(([k, u]) => rec(k, u - DEFAULT_ACCOUNT_COOLDOWN_MS) && delete acc.guessed[k])
  }
  const resetAt = Math.max(0, ...ds.map((e) => codec.effectiveCutCooldownResetAt(e.cut, now)))
  return { ...acc, resetAt }
}

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticSwitchOnwardCause = HostUsageLimitOnwardCause

export type AutomaticAccountSwitchTerminalSubject = {
  kind: 'terminal'
  paneKey: string
  ptyId: string
  transcriptPath?: string
  model?: string
  resumes: boolean
}

export type AutomaticAccountSwitchSourceProof =
  | { kind: 'managed'; accountId: string }
  | { kind: 'system' }
  | { kind: 'legacy' }
  | { kind: 'unknown' }

export type AutomaticAccountSwitchCut = {
  commandsRunning?: boolean
  id: string
  record?: AgentSessionRecord
  subject?: AutomaticAccountSwitchTerminalSubject
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
  /** Explicit attribution proof; `legacy` and `unknown` may route by home but never mark cooldowns. */
  sourceProof?: AutomaticAccountSwitchSourceProof
  /** A follower may move the selected account only while its own quota hold still applies. */
  spentHost?: () => boolean
  activeMissingModel?: boolean
  childWorkActive?: boolean
  /** Set when hopping onward from a switched-to account that failed on continue. */
  onward?: {
    accountId: string
    signedOutAt: number
    cause?: AutomaticSwitchOnwardCause
    resetsAt?: number
    noSubscription?: NoSubscriptionStop
  }
}

export const recoverySubject = ({ record, home, subject, cut }: AutomaticAccountSwitchCut) =>
  record ? { record, model: cut.model } : { accountHome: home, model: subject?.model }

export type AutomaticSwitchStop =
  | AutomaticAccountSwitchReason
  | 'waiting'
  | { external: ReadonlySet<string> }

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  stop?: (reason: AutomaticSwitchStop) => undefined
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  hasRoom?: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  timedOut?: true
  reason: AutomaticAccountSwitchSkipReason
  /** Present when an onward hop stopped on a signed-out account. */
  onwardFrom?: string
  onwardCause?: AutomaticSwitchOnwardCause
  hop?: number
  /** For `stays-on-profile`: the profile this chat keeps and the one new chats use. */
  profiles?: { from: string; to: string }
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      reread?: AutomaticAccountSwitchAttemptProps['reread']
      movedFrom?: string
      movedTo?: string
      onwardCause?: AutomaticSwitchOnwardCause
      hop?: number
      handledHops?: ReadonlyMap<string, number | undefined>
      handled?: readonly AutomaticAccountSwitchCut[]
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | {
      reread?: AutomaticAccountSwitchAttemptProps['reread']
      reasons: readonly AutomaticAccountSwitchSkip[]
      cooldownRoom?: AutomaticAccountSwitchCooldownRoom
      /** Not decided this attempt (agy was busy): the sweep tries them again. Never also in `reasons`. */
      deferred?: readonly AutomaticAccountSwitchCut[]
    }

export type ForegroundRefusal = Extract<TerminalHoldReason, `foreground_${string}` | 'team_lead'>
export type AutomaticSwitchTerminalPane = {
  agent: TuiAgent
  pty: RuntimePtyWorktreeRecord
  /** Status/transition pane key (`tabId:leafId`), matching `agentTransitions.phaseOf(paneKey)`. */
  paneKey: string
  session: AgentProviderSessionMetadata | null
  cannotFollow?: boolean
  cannotFollowReason?: 'shared_session' | 'team_lead' | 'missing_session'
}

export type AutomaticSwitchTerminalLimit = AgentSessionUsageLimit & {
  refused?: HostUsageLimitCut['refused']
  group?: string
  cause?: 'quota' | 'prediction-denied'
}

export type AutomaticSwitchTerminalAdapter = {
  agents: readonly TuiAgent[]
  panes(): Promise<readonly AutomaticSwitchTerminalPane[]>
  ptyIds?(): Iterable<string>
  sessionRowPaneKeys?(sessionId: string): Iterable<string>
  paneForKey?(paneKey: string): AutomaticSwitchTerminalPane | null
  warm?(): Promise<boolean>
  limit?(row: AgentStatusIpcPayload, now: number): AutomaticSwitchTerminalLimit | null
  paneAccount(pane: AutomaticSwitchTerminalPane): string | null | undefined
  accountRevision?(): number
  hostAccount(): string | null
  noteOffHostLimit?(
    accountId: string | null,
    resetAt: number,
    now: number,
    group?: string,
    limit?: AutomaticSwitchTerminalLimit,
    turnEndedAt?: number
  ): void
  isAccountSpent?(
    accountId: string | null,
    cooldowns: Readonly<Record<string, number>> | undefined,
    now: number,
    group?: string
  ): boolean
  resumes: boolean
  continueBeforePaste?(
    pane: AutomaticSwitchTerminalPane,
    ptyId: string
  ): Promise<string | undefined>
  paneStillMoves?(
    pane: AutomaticSwitchTerminalPane,
    move?: 'initial' | 'retry'
  ): boolean | Promise<boolean | ForegroundRefusal>
  noteRestarted?(
    ptyId: string,
    accountId: string | null | undefined,
    context?: { previousPtyId: string; session: AgentProviderSessionMetadata | null }
  ): void
}

export type AutomaticSwitchAdapter = {
  provider: AutomaticSwitchProvider
  liveAccount?(
    id: string | null | undefined,
    model: string | undefined,
    now: number
  ): 'spent' | 'healthy' | 'unknown' | undefined
  /** Undefined when available, null when spent with no known reset. */
  targetHold?(
    account: string | null | undefined,
    group: string | AccountQuotaDemand | undefined,
    now: number,
    local?: LocalCooldown
  ): number | null | undefined
  /** True when an automatically picked host account has a fresh list that lacks `model`. */
  modelHold?(
    account: string | null | undefined,
    model: string | undefined,
    source: { home?: string; accountId?: string | null },
    now: number,
    cache?: CodexModelCache
  ): Promise<boolean>
  standing?(refused: HostUsageLimitCut['refused'], now: number): Set<string | null>
  label: string
  after(): number
  idle(): boolean
  stateKey(now: number): string
  /** Display only: true when another saved account could take a limited chat over. */
  hasOtherAccount?: () => boolean
  holdsAcquire?: boolean
  /** Join a concurrent host move without starting another selection. */
  followHostMove?: (
    cutId: string,
    source: string,
    at: number,
    onward: boolean,
    commit: boolean
  ) => boolean
  /** True when an early reset already renewed account `id` in every window this stop names. */
  isRenewed?(id: string | null | undefined, cut: Partial<HostUsageLimitCut>, now: number): boolean
  /** Returns the currently selected host account id when `cutId` is eligible for an onward hop. */
  onwardAccount?: (
    cutId: string,
    record: AgentSessionRecord | undefined,
    failedAccountId: string | undefined
  ) => string | undefined
  /** True while a failed continue's failing account is still selected and not recovered. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string,
    cause?: AutomaticSwitchOnwardCause
  ) => boolean
  terminal?: AutomaticSwitchTerminalAdapter
  /** Advances a blocked Codex host selection once for a real resume launch. */
  advanceBlockedSelectionForResume?(input: {
    transcriptPath: string
    activeHome: string
    sourceHome: string
    model?: string
  }): Promise<boolean>
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
