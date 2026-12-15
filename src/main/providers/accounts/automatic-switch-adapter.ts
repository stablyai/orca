import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RecoveryTranscriptReader } from './account-recovery-history'
import {
  nextAutomaticAccountSwitchState,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type {
  AccountSwitchSettings,
  AutomaticAccountSwitchSkipReason,
  ManagedAccountLane
} from './automatic-switch-reason'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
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

export function nextProvenAgySwitchState(
  before: AutomaticAccountSwitchSettings,
  trigger: AutomaticAccountSwitchCut,
  cooldownKey: string,
  resetAt: number,
  handledIds: readonly string[],
  at: number,
  extraCooldowns: () => Readonly<Record<string, number>> | undefined
) {
  const proven = !trigger.onward && isProvenChargeCut(trigger)
  return nextAutomaticAccountSwitchState(
    before,
    'antigravity',
    proven ? cooldownKey : undefined,
    resetAt,
    handledIds,
    at,
    proven ? extraCooldowns() : undefined
  )
}

export function provenManagedSwitchCooldown(
  provider: OrderedAccountProvider,
  affected: readonly AutomaticAccountSwitchCut[],
  onward: boolean,
  now: number,
  cutResetAt: (cut: AutomaticAccountSwitchCut['cut'], now: number) => number,
  sourceKey: () => string
): { sourceKey: string | undefined; resetAt: number } {
  if (onward) {
    return { sourceKey: undefined, resetAt: 0 }
  }
  const proven = affected.filter(isProvenChargeCut)
  const resetSource = proven.length > 0 ? proven : affected
  const allSystem = proven.length > 0 && proven.every((e) => e.sourceProof?.kind === 'system')
  return {
    sourceKey:
      proven.length === 0
        ? undefined
        : allSystem
          ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
          : sourceKey(),
    resetAt: Math.max(0, ...resetSource.map((e) => cutResetAt(e.cut, now)))
  }
}

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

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
  /** Recheck the roster from the cut's source for an explanation only. */
  blockedFollowTarget?: string
  /** Explicit attribution proof; `legacy` and `unknown` may route by home but never mark cooldowns. */
  sourceProof?: AutomaticAccountSwitchSourceProof
  /** Set when hopping onward from a switched-to account that failed sign-in on continue. */
  onward?: { accountId: string; signedOutAt: number }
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
  /** Present when an onward hop stopped on this signed-out account. */
  onwardFrom?: string
  hop?: number
  /** For `stays-on-profile`: the profile this chat keeps and the one new chats use. */
  profiles?: { from: string; to: string }
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedFrom?: string
      movedTo?: string
      hop?: number
      handled?: readonly AutomaticAccountSwitchCut[]
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | {
      recovered?: ReadonlyMap<AutomaticAccountSwitchCut, number>
      reasons: readonly AutomaticAccountSwitchSkip[]
      /** Not decided this attempt (agy was busy): the sweep tries them again. Never also in `reasons`. */
      deferred?: readonly AutomaticAccountSwitchCut[]
      settled?: Promise<void>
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
}

export type AutomaticSwitchTerminalAdapter = {
  agents: readonly TuiAgent[]
  panes(): Promise<readonly AutomaticSwitchTerminalPane[]>
  ptyIds?(): Iterable<string>
  sessionRowPaneKeys?(sessionId: string): Iterable<string>
  paneForKey?(paneKey: string): AutomaticSwitchTerminalPane | null
  warm?(): Promise<void>
  limit?(row: AgentStatusIpcPayload, now: number): AutomaticSwitchTerminalLimit | null
  paneAccount(pane: AutomaticSwitchTerminalPane): string | null | undefined
  hostAccount(): string | null
  noteOffHostLimit?(accountId: string | null, resetAt: number, now: number): void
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
  label: string
  after(): number
  idle(): boolean
  accountCount?: () => number
  pendingMutation?: () => Promise<void> | undefined
  stateKey(now: number): string
  /** Display only: true when another saved account could take a limited chat over. */
  hasOtherAccount?: () => boolean
  holdsAcquire?: boolean
  historyTarget?: () => string | null
  canFollow?: (
    cut: AutomaticAccountSwitchCut,
    current: () => boolean,
    timeoutMs: number
  ) => Promise<boolean>
  /** Returns the currently selected host account id when `cutId` is eligible for an onward hop. */
  onwardAccount?: (
    cutId: string,
    record: AgentSessionRecord | undefined,
    failedAccountId: string | undefined
  ) => string | undefined
  /** True while a signed-out continue's failing account is still selected and not re-authenticated. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string
  ) => boolean
  terminal?: AutomaticSwitchTerminalAdapter
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}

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

export type ManagedSwitchDeps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  deferChatHistory?: boolean
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}
