import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type {
  ClientCapabilities,
  SessionConfigOption,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import type { AcpExtensionRequest } from '../protocol/acp-session-runtime-options'
import type { AcpUpdateNormalization } from './acp-update-normalization-dialect'
import type { AgentGoalStopEvidence } from '#shared/agent-session/journal/agent-journal-status-item-fields'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>
/** The hook groups a dialect takes from the update and hosted-session extensions. */
export type AcpUpdateAndHostedSessionDialect = AcpUpdateNormalization & AcpHostedSessionDialect

/** The one process now running a session; a later process for the same session is another host. */
export type AcpSessionHost = Readonly<Record<string, string | number>>

/** Hooks for an agent whose sessions run in a background process of its own: they work, end and
 *  change apart from the ACP process Orca talks to. */
export type AcpHostedSessionDialect = {
  /** initialize fields that make the agent ask Orca for permission whatever its own settings say,
   *  sent for Ask and under a team's block; other chats follow those settings. */
  askCapabilities?: Pick<ClientCapabilities, '_meta'>
  /** Makes a running session that initialize left to the agent's settings ask from now on. */
  askFromNow?(request: AcpExtensionRequest, sessionId: string): Promise<void>
  /** What an update says of the agent's own work: `working` keeps its turn open through silence,
   *  `ended` ends it, and `idle` leaves it to the quiet period. */
  agentPhase?(update: SessionUpdate): 'working' | 'idle' | 'ended' | undefined
  /** What a permission card shows would run, for an agent whose titles only preview it. */
  permissionInput?(toolCall: ToolCallUpdate): unknown
  /** For an agent that echoes a prompt and then refuses it as busy: whether this update shows it
   *  took one. Until then, or its answer, the send is not accepted. */
  promptTaken?(update: SessionUpdate): boolean
  /** Whether the agent streams a turn although it just reported that one ended. */
  silentTurnRunning?(request: AcpExtensionRequest, sessionId: string): Promise<boolean>
  /** Whether the agent still holds this session; read before a message when it can drop one silently. */
  sessionAttached?(request: AcpExtensionRequest, sessionId: string): Promise<boolean>
  /** Names the session's host while the agent still answers; its process may die before it closes it. */
  sessionHost?(request: AcpExtensionRequest, sessionId: string): Promise<AcpSessionHost | undefined>
  /** Read-only confirmation of a saved recovery; never replays pause or resume. */
  confirmGoalStopRecovery?(
    request: AcpExtensionRequest,
    sessionId: string,
    evidence: AgentGoalStopEvidence
  ): Promise<boolean>
  /** Whether the agent runs work no turn shows, which stopping an idle chat would end. */
  hasBackgroundWork?(request: AcpExtensionRequest, sessionId: string): Promise<boolean>
  /** The agent spells one model value differently from menu to menu; Orca keeps one spelling. */
  modelValues?: {
    toOrca(options: SessionConfigOption[]): SessionConfigOption[]
    /** The menu's own row for a value saved under the other spelling. */
    listed(value: string, option: SelectOption, listed?: readonly { id: string }[]): string
    toWire(value: string, option: SelectOption): string
    /** Whether the session's menu leaves out models it would accept, which `listModels` adds. */
    partial(options: readonly SessionConfigOption[]): boolean
    /** Whether writing this value also makes it the agent's default for new chats and terminals. */
    savesDefault(value: string, option: SelectOption): boolean
  }
  /** Every model the session accepts, read without switching it. */
  listModels?(request: AcpExtensionRequest, sessionId: string): Promise<AgentSessionModelOption[]>
}
