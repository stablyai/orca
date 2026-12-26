import type {
  AntigravityActiveWorkerDispatch,
  AntigravityOrchestrationMcpRole
} from '../../runtime/orchestration/mcp-relay/antigravity-orchestration-mcp-contract'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AcpChildStops } from '../acp-dialects/acp-dialect'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import type { AcpStructuredTurns } from '../turns/acp-structured-turns'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'

export type AcpStructuredSession = {
  events?: StructuredAgentSessionEventSink
  sessionId: string
  fence: number
  acquisitionGeneration: string
  spec: AcpLaunchSpec
  /** The session's folder on the agent's host. */
  cwd: string
  /** This chat's own inline visuals scratch folder on the agent's host, when visuals are enabled. */
  visualsScratchFolder?: string
  /** This host's sealed `ORCA_CLI_COMMAND` path for the child process, when resolved. */
  orcaCliCommand?: string
  /** The child process's `PATHEXT` value on Windows, when present. */
  windowsPathext?: string
  /** Session-scoped loopback orchestration MCP server granted for this Antigravity ACP child. */
  orcaOrchestrationMcp?: { serverName: string; role: AntigravityOrchestrationMcpRole }
  /** Whether this chat currently holds an active orchestration worker dispatch. */
  hasActiveWorkerDispatch?: () => boolean
  /** The active orchestration worker dispatch assigned to this chat, when present. */
  getActiveWorkerDispatch?: () => AntigravityActiveWorkerDispatch | null
  /** Session modes this launch reports as Orca's permission modes. */
  permissionModes: Readonly<Partial<Record<AgentChatPermissionMode, string>>> | undefined
  /** The chat's permission choice this agent applies now; a pick moves it once applied. */
  permission: AgentChatPermissionChoice
  /** Full access came from launch arguments, so only a restart can take it away. */
  launchArgsGrantFullAccess: boolean
  /** A kept agent that had ended when its acquisition finished: it only replays its output. */
  endedBeforeAcquire?: true
  childStops?: AcpChildStops
  connection: AcpStructuredConnection
  lane: AcpStructuredLane
  prompts: AcpStructuredPrompts
  options: AcpStructuredOptions
  turns: AcpStructuredTurns
  closeRequested: boolean
  /** Why Orca stopped this agent after its own failure (stream loss, a refused journal write). */
  failureClose: string | null
  /** Null while provider events can still reach the journal. */
  journalClosed: string | null
  historyCatchUp?: AbortController
  resumeCursor?: string
  persistedResumeCursor?: string
  resumeCursorWriteRevision?: number
  resumeCursorWrite?: Promise<void>
  syncResumeCursor?: () => void
  /** Exit was proven and reported to the host. */
  ended: boolean
  exitObservedAt: number | null
  unbindReadingControl?: () => void
  dispose: () => void
  open: (signal: AbortSignal) => Promise<StructuredAgentSessionProviderOpenResult>
}
