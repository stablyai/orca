import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import type { AgentGenerationFailureOutput } from '../../text-generation/failures/agent-failure-output'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'

/** null means unavailable/canceled: no failure to display or retry. */
export type StructuredChatNameGeneration =
  | { name: string }
  | { error: string; errorCode?: string; failureOutput?: AgentGenerationFailureOutput }
  | null

export type StructuredChatNamingDeps = {
  getStore: () =>
    | (Pick<
        AgentSessionRecordStore,
        'getRecord' | 'compareAndSetConversationName' | 'setUserConversationName'
      > &
        Partial<Pick<AgentSessionRecordStore, 'userNameVersion'>>)
    | null
  getSettings: () => Pick<
    GlobalSettings,
    'nativeChatAutoName' | 'sourceControlAi' | 'antigravityChatNaming'
  >
  readFirstPrompt: (sessionId: string, hostStartedAt: number) => Promise<string>
  /** The current context's first prompt, for a name the user asked for again. */
  readJournalFirstPrompt: (sessionId: string) => Promise<string>
  /** The title the chat's own agent saved for it, read without a model request. */
  readOwnTitle?: (sessionId: string) => Promise<string | null>
  now?: () => number
  workerTaskTitle: (record: AgentSessionRecord) => { title: string } | null
  isWorkerChat?: (record: AgentSessionRecord) => boolean
  isBotHomeChat?: (record: AgentSessionRecord) => boolean
  /** A Home name Orca gave in this chat's bot home, which a replaced Home's provider still reports. */
  isBotHomeName?: (record: AgentSessionRecord, name: string) => boolean
  /** Synchronous preflight for whether explicit regeneration can run for this chat. */
  canGenerate?: (record: AgentSessionRecord) => boolean
  generate: (
    record: AgentSessionRecord,
    firstPrompt: string,
    shouldExecute?: () => boolean
  ) => Promise<StructuredChatNameGeneration>
  onNamed: (workspaceId: string, sessionId: string) => void
  logger: StructuredAgentSessionLogger
  wait?: (ms: number) => Promise<void>
}
