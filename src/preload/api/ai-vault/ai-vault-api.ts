import type {
  ConversationReference,
  ConversationReferenceCreate,
  ConversationReferenceRead,
  ConversationReferenceRetarget,
  ConversationReferencePage
} from '../../../shared/conversation-reference'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type {
  AiVaultSessionHandoffArgs,
  AiVaultSessionHandoffResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import type {
  AiVaultFirstUserPromptArgs,
  AiVaultFirstUserPromptResult,
  AiVaultListArgs,
  AiVaultListResult,
  AiVaultSubagentListArgs,
  AiVaultSubagentListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import type {
  AiVaultPrepareSessionResumeRequest,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type {
  ExecutionHostId,
  ExecutionHostScope
} from '../../../shared/execution-host/execution-host'
import type {
  AiVaultScanPartialSessionsUpdate,
  AiVaultScanProgress,
  AiVaultScanProgressUpdate
} from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'

export type AiVaultApi = {
  createConversationReference: (
    request: ConversationReferenceCreate
  ) => Promise<ConversationReference>
  readConversationReference: (
    request: ConversationReferenceRead
  ) => Promise<ConversationReferencePage>
  /** A new reference to the same chat: live, or pinned where the chat is now. */
  retargetConversationReference: (
    request: ConversationReferenceRetarget
  ) => Promise<ConversationReference>
  /** Omitted host means this host; `all` is merged by this desktop across every enumerated host. */
  searchSessions: (
    request: AiVaultSearchRequest,
    executionHostScope?: ExecutionHostScope
  ) => Promise<AiVaultSearchResponse>
  /** Status describes one index, so it never accepts the `all` scope. */
  searchStatus: (executionHostScope?: ExecutionHostId) => Promise<AiVaultSearchStatus>
  /** Paired servers only; SSH rejects as unsupported, older servers as host-too-old. */
  setSearchEnabled: (
    executionHostId: ExecutionHostId,
    enabled: boolean
  ) => Promise<AiVaultSearchStatus>
  /** Rebuilds the local index after deletion. */
  clearSearchIndex: () => Promise<void>
  listSessions: (args?: AiVaultListArgs) => Promise<AiVaultListResult>
  resolveSessionTitles: (args: AiVaultSessionTitlesArgs) => Promise<AiVaultSessionTitlesResult>
  cancelListSessions: (args: { requestToken: string }) => Promise<void>
  prepareSessionResume: (
    args: AiVaultPrepareSessionResumeRequest
  ) => Promise<AiVaultPrepareSessionResumeResult>
  /** Saves a database-backed session's full conversation on its own host for a hand-off. */
  prepareSessionHandoff: (args: AiVaultSessionHandoffArgs) => Promise<AiVaultSessionHandoffResult>
  listSubagentSessions: (args: AiVaultSubagentListArgs) => Promise<AiVaultSubagentListResult>
  getFirstUserPrompt: (args: AiVaultFirstUserPromptArgs) => Promise<AiVaultFirstUserPromptResult>
  /** Moves a deletable session's transcript to the OS trash; local sessions only. */
  deleteSession: (args: AiVaultDeleteSessionArgs) => Promise<AiVaultDeleteSessionResult>
  /** Fires when any app window regains OS focus. */
  onWindowFocused: (callback: () => void) => () => void
  /** The local scan entry for a request key, if it is still retained. */
  getScanProgress: (scanKey: string) => Promise<AiVaultScanProgress | null>
  onScanProgress: (callback: (update: AiVaultScanProgressUpdate) => void) => () => void
  onScanPartialSessions?: (
    callback: (update: AiVaultScanPartialSessionsUpdate) => void
  ) => () => void
}
