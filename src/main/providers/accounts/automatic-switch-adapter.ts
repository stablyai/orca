import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import type { AccountQuotaDemand } from '../../../shared/agent-accounts/next-account-in-order'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import * as hostSettings from '../../../shared/settings/host-owned-settings'
import { readAgyConversationBackend } from '../../antigravity/agy-conversation-backend'
import { agyRecordResumeCursor } from '../../antigravity/agy-quota-group'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/antigravity-chat-sign-in'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type * as rsn from './automatic-switch-reason'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AutomaticAccountSwitchReason } from '../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import * as fallbackCd from '../../../shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'

export const MANAGED_ACCOUNT_LANES: Record<OrderedAccountProvider, rsn.ManagedAccountLane> = {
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

export const isExternalLoginAccountId = (id: string | undefined): boolean =>
  Boolean(id?.startsWith('auth:'))

export const isExternalLoginSwitchCut = (
  cut: Pick<AutomaticAccountSwitchCut, 'record' | 'cut' | 'launchedAccountId'>
): boolean => {
  const id = cut.record
    ? usageLimitCutLaunch(cut.record, cut.cut.fence, cut.cut.launchAccount).accountId
    : undefined
  return isExternalLoginAccountId(cut.launchedAccountId) || isExternalLoginAccountId(id)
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

export function classifyEmptyAgyCuts(
  input: HostAutomaticAccountSwitchRequest,
  settings: hostSettings.AutomaticAccountSwitchSettings & { antigravityChatAuth?: unknown },
  now: number
): AutomaticAccountSwitchReason {
  const after = hostSettings.automaticAccountSwitchAfter(settings, 'antigravity')
  if (after >= now || antigravitySignInHoldsNativeLogin()) {
    return 'person_or_newer_work'
  }
  if (!savedChatAuthIsPersonal(settings.antigravityChatAuth)) {
    return 'external_login'
  }
  let unknown = false
  let badCursor = false
  for (const t of input.cuts) {
    const cursor = t.record ? agyRecordResumeCursor(t.record) : undefined
    const backend = readAgyConversationBackend(cursor ?? undefined)
    if (isExternalLoginSwitchCut(t) || (backend && backend.auth !== 'agy-login')) {
      return 'external_login'
    }
    badCursor ||= Boolean(cursor && !backend)
    unknown ||= input.isCurrent(t) && !t.onward && !agyCutAccount(t)
  }
  return input.cuts.length > 0 && input.cuts.every((c) => c.cut.chain !== 0)
    ? 'not_eligible'
    : unknown
      ? 'source_unknown'
      : badCursor
        ? 'could-not-check'
        : 'person_or_newer_work'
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

export function provenManagedSwitchCooldown(
  provider: OrderedAccountProvider,
  affected: readonly AutomaticAccountSwitchCut[],
  onward: boolean,
  now: number,
  sourcePayer: () => codec.CooldownPayer | undefined,
  recovery?: {
    rateLimits?: Pick<RateLimitService, 'cachedAccountUsage'> | null
    hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  }
): { explicit: Record<string, number>; guessed: Record<string, number>; resetAt: number } {
  if (onward) {
    return { explicit: {}, guessed: {}, resetAt: 0 }
  }
  const proven = affected.filter(isProvenChargeCut)
  const resetSource = proven.length > 0 ? proven : affected
  const hasEx = (e: AutomaticAccountSwitchCut) =>
    e.cut.resetsAt !== undefined || Boolean(e.cut.blockers?.some((b) => b.resetsAt !== undefined))
  const ex = resetSource.filter(hasEx)
  const ds = ex.length > 0 ? ex : resetSource
  const acc: Record<'explicit' | 'guessed', Record<string, number>> = { explicit: {}, guessed: {} }
  const fallback = proven.length ? sourcePayer() : undefined
  for (const entry of proven) {
    const payer = entry.sourceProof?.kind === 'system' ? ({ kind: 'system' } as const) : fallback
    if (payer) {
      codec.mergeCooldownUpdates(acc, codec.cooldownUpdatesFromCut(provider, payer, entry.cut, now))
    }
  }
  const ge = recovery ? Object.entries(acc.guessed) : []
  if (ge.length > 0 && recovery) {
    const obs = recovery.rateLimits?.cachedAccountUsage(provider, true)
    const rec = fallbackCd.createProviderRecoveryCheck(
      provider,
      obs,
      now,
      recovery.hasRecoveredAfter
    )
    ge.forEach(
      ([k, u]) => rec(k, u - fallbackCd.DEFAULT_ACCOUNT_COOLDOWN_MS) && delete acc.guessed[k]
    )
  }
  const resetAt = Math.max(0, ...ds.map((e) => codec.effectiveCutCooldownResetAt(e.cut, now)))
  return { ...acc, resetAt }
}

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticSwitchOnwardCause = 'signed-out' | 'quota' | 'prediction-denied'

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
  id: string
  record?: AgentSessionRecord
  subject?: AutomaticAccountSwitchTerminalSubject
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
  /** Explicit attribution proof; `legacy` and `unknown` may route by home but never mark cooldowns. */
  sourceProof?: AutomaticAccountSwitchSourceProof
  /** Set when hopping onward from a switched-to account that failed on continue. */
  onward?: {
    accountId: string
    signedOutAt: number
    cause?: AutomaticSwitchOnwardCause
    resetsAt?: number
  }
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: rsn.AutomaticAccountSwitchSkipReason
  /** Present when an onward hop stopped on a signed-out account. */
  onwardFrom?: string
  onwardCause?: AutomaticSwitchOnwardCause
  hop?: number
  /** For `stays-on-profile`: the profile this chat keeps and the one new chats use. */
  profiles?: { from: string; to: string }
}

export type AutomaticAccountSwitchStop = {
  stopped: AutomaticAccountSwitchReason
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedFrom?: string
      movedTo?: string
      onwardCause?: AutomaticSwitchOnwardCause
      hop?: number
      handledHops?: ReadonlyMap<string, number | undefined>
      handled?: readonly AutomaticAccountSwitchCut[]
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | {
      reasons: readonly AutomaticAccountSwitchSkip[]
      /** Not decided this attempt (agy was busy): the sweep tries them again. Never also in `reasons`. */
      deferred?: readonly AutomaticAccountSwitchCut[]
    }

export type AutomaticAccountSwitchOutcome =
  | AutomaticAccountSwitchResult
  | AutomaticAccountSwitchStop

export type AutomaticSwitchTerminalPane = {
  agent: TuiAgent
  pty: RuntimePtyWorktreeRecord
  /** Status/transition pane key (`tabId:leafId`), matching `agentTransitions.phaseOf(paneKey)`. */
  paneKey: string
  session: AgentProviderSessionMetadata | null
  cannotFollow?: boolean
}

export type AutomaticSwitchTerminalLimit = AgentSessionUsageLimit & {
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
  paneStillMoves?(pane: AutomaticSwitchTerminalPane): boolean | Promise<boolean>
  noteRestarted?(
    ptyId: string,
    accountId: string | null | undefined,
    context?: { previousPtyId: string; session: AgentProviderSessionMetadata | null }
  ): void
}

export type AutomaticSwitchAdapter = {
  provider: AutomaticSwitchProvider
  /** Undefined when available, null when spent with no known reset. */
  targetHold?(
    account: string | null | undefined,
    group: string | AccountQuotaDemand | undefined,
    now: number
  ): number | null | undefined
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
  }): Promise<boolean>
  switch(request: HostAutomaticAccountSwitchRequest): Promise<AutomaticAccountSwitchOutcome>
}
