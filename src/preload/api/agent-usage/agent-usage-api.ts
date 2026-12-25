import type {
  MistralVibeUsageSnapshot,
  MistralVibeUsageBreakdownKind
} from '../../../shared/agent-usage/analytics/mistral-vibe-usage-types'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { UsageReadingsSnapshot } from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type {
  BackendConnectionListener,
  BackendConnectionPurpose
} from '../../../shared/backend/backend-service-constants'
import type {
  ClaudeUsageBreakdownKind,
  ClaudeUsageSnapshot
} from '../../../shared/agent-usage/analytics/claude-usage-types'
import type {
  CodexUsageBreakdownKind,
  CodexUsageSnapshot
} from '../../../shared/agent-usage/analytics/codex-usage-types'
import type {
  OpenCodeUsageBreakdownKind,
  OpenCodeUsageSnapshot
} from '../../../shared/agent-usage/analytics/opencode-usage-types'
import type {
  MuseUsageBreakdownKind,
  MuseUsageSnapshot
} from '../../../shared/agent-usage/analytics/muse-usage-types'
import type {
  AntigravityTargetUsageRead,
  ClaudeRateLimitResetResult,
  CodexRateLimitResetResult,
  HeldTargetUsageLogins,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  TargetUsageReadProvider,
  RuntimeTargetUsageRead,
  UseClaudeResetGrantRequest
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export type UsageProviderSnapshot = {
  scanState: unknown
  summary: { scope: string; range: string }
  daily: unknown[]
  modelBreakdown: unknown[]
  recentSessions: unknown[]
}

export type UsageQueryArgs<Snapshot extends UsageProviderSnapshot> = Pick<
  Snapshot['summary'],
  'scope' | 'range'
>

export type UsageProviderApi<Snapshot extends UsageProviderSnapshot, BreakdownKind> = {
  onConnectionChanged?: (listener: BackendConnectionListener) => () => void
  getScanState: (purpose?: BackendConnectionPurpose) => Promise<Snapshot['scanState']>
  setEnabled: (args: { enabled: boolean }) => Promise<Snapshot['scanState']>
  refresh: (args?: { force?: boolean }) => Promise<Snapshot['scanState']>
  getSnapshot: (
    args: UsageQueryArgs<Snapshot> & { limit?: number },
    purpose?: BackendConnectionPurpose
  ) => Promise<Snapshot>
  getSummary: (args: UsageQueryArgs<Snapshot>) => Promise<Snapshot['summary']>
  getDaily: (args: UsageQueryArgs<Snapshot>) => Promise<Snapshot['daily']>
  getBreakdown: (
    args: UsageQueryArgs<Snapshot> & { kind: BreakdownKind }
  ) => Promise<Snapshot['modelBreakdown']>
  getRecentSessions: (
    args: UsageQueryArgs<Snapshot> & { limit?: number }
  ) => Promise<Snapshot['recentSessions']>
}

export type ClaudeUsageApi = UsageProviderApi<ClaudeUsageSnapshot, ClaudeUsageBreakdownKind>

export type CodexUsageApi = UsageProviderApi<CodexUsageSnapshot, CodexUsageBreakdownKind>

export type OpenCodeUsageApi = UsageProviderApi<OpenCodeUsageSnapshot, OpenCodeUsageBreakdownKind>

export type MistralVibeUsageApi = UsageProviderApi<
  MistralVibeUsageSnapshot,
  MistralVibeUsageBreakdownKind
>

export type MuseUsageApi = UsageProviderApi<MuseUsageSnapshot, MuseUsageBreakdownKind>

export type RateLimitsApi = {
  get: () => Promise<RateLimitState>
  getReadings?: (hostId?: string) => Promise<UsageReadingsSnapshot>
  refresh: (displayedAccounts?: readonly RuntimeTargetUsageProvider[]) => Promise<RateLimitState>
  refreshOnOwnerReturn: () => Promise<void>
  refreshCodexForTarget: (target: RateLimitRuntimeTarget) => Promise<RateLimitState>
  consumeCodexResetCredit: () => Promise<CodexRateLimitResetResult>
  useClaudeResetGrant: (request: UseClaudeResetGrantRequest) => Promise<ClaudeRateLimitResetResult>
  refreshClaudeForTarget: (target: RateLimitRuntimeTarget) => Promise<RateLimitState>
  /** True on web where refreshClaudeForTarget already runs active and inactive Claude on the server. */
  claudeTargetRefreshIncludesInactive?: boolean
  fetchInactiveClaudeAccounts: (nativeChatPreview?: boolean, force?: boolean) => Promise<void>
  fetchInactiveCodexAccounts: (force?: boolean) => Promise<void>
  fetchInactiveAntigravityAccounts: (force?: boolean) => Promise<void>
  refreshGrok: () => Promise<RateLimitState>
  refreshKimi: () => Promise<RateLimitState>
  refreshCursor: () => Promise<RateLimitState>
  refreshCopilot: () => Promise<RateLimitState>
  refreshOpenCodeGo: () => Promise<RateLimitState>
  refreshZcode: () => Promise<RateLimitState>
  refreshDeepSeek: () => Promise<RateLimitState>
  refreshAntigravity: () => Promise<RateLimitState>
  /** Null when this client cannot read another runtime's accounts (web). */
  readUsageForRuntimeTarget: (
    target: RateLimitRuntimeTarget,
    providers: TargetUsageReadProvider[],
    explicit?: boolean,
    heldLogins?: HeldTargetUsageLogins
  ) => Promise<RuntimeTargetUsageRead | null>
  /** Null when this client cannot read another runtime's Antigravity CLI (web). */
  readAntigravityUsageForTarget: (
    target: RateLimitRuntimeTarget,
    explicit?: boolean
  ) => Promise<AntigravityTargetUsageRead | null>
  onUpdate: (callback: (state: RateLimitState) => void) => () => void
  onUsageUpdate?: (callback: (updates: AccountUsageUpdate[]) => void) => () => void
}
