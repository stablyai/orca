import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AutomaticAccountSwitchSkipReason,
  ManagedAccountLane
} from './automatic-switch-reason'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  createProviderRecoveryCheck,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'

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
  const launch = usageLimitCutLaunch(record.launchedAccount, cut.fence, cut.launchAccount)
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

export const isEligibleSwitchChain = (chain: number): boolean =>
  chain >= 0 && chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT

export function provenManagedSwitchCooldown(
  provider: OrderedAccountProvider,
  affected: readonly AutomaticAccountSwitchCut[],
  onward: boolean,
  now: number,
  cutResetAt: (cut: AutomaticAccountSwitchCut['cut'], now: number) => number,
  sourceKey: () => string,
  recovery?: {
    rateLimits?: Pick<RateLimitService, 'cachedAccountUsage'> | null
    hasRecoveredAfter?: (key: string, since: number) => boolean
  }
): { sourceKey: string | undefined; resetAt: number; guessed: boolean } {
  if (onward) {
    return { sourceKey: undefined, resetAt: 0, guessed: false }
  }
  const proven = affected.filter(isProvenChargeCut)
  const resetSource = proven.length > 0 ? proven : affected
  const explicit = resetSource.filter((e) => e.cut.resetsAt !== undefined)
  const deadlineSource = explicit.length > 0 ? explicit : resetSource
  const allSystem = proven.length > 0 && proven.every((e) => e.sourceProof?.kind === 'system')
  const key =
    proven.length === 0
      ? undefined
      : allSystem
        ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
        : sourceKey()
  const resetAt = Math.max(0, ...deadlineSource.map((e) => cutResetAt(e.cut, now)))
  const guessed = explicit.length === 0
  const stale =
    guessed &&
    key !== undefined &&
    recovery !== undefined &&
    createProviderRecoveryCheck(
      provider,
      recovery.rateLimits?.cachedAccountUsage(provider, true),
      recovery.hasRecoveredAfter
    )(key, resetAt - DEFAULT_ACCOUNT_COOLDOWN_MS)
  return { sourceKey: stale ? undefined : key, resetAt, guessed: guessed && !stale }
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

export type AutomaticSwitchTerminalPane = {
  agent: TuiAgent
  pty: RuntimePtyWorktreeRecord
  /** Status/transition pane key (`tabId:leafId`), matching `agentTransitions.phaseOf(paneKey)`. */
  paneKey: string
  session: AgentProviderSessionMetadata | null
  cannotFollow?: boolean
}

export type AutomaticSwitchTerminalLimit = {
  resetsAt?: number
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
    guessed?: boolean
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
    group: string | undefined,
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
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
