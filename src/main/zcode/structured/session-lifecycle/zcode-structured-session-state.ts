import { randomUUID } from 'node:crypto'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionAtRestCommands } from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionLifecycleEvent
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredLaunchRequest } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { ZcodeSessionMcpServer } from '../../../bots/bot-tools-zcode'
import type { ZcodeChatCredentials } from '../credentials/zcode-chat-credentials'
import type { ZcodeNamingRuns } from '../naming/zcode-naming-run'
import type { ZcodeSendSettlement } from '../turns/zcode-structured-turns'

// How a durable session record becomes a zcode app-server process launch, and the child's wiring.

export type ZcodeLaunchModel = {
  providerId: string
  modelId: string
  reasoningLevel?: string
}

export type ZcodeStructuredLaunch = {
  command: string
  prefixArgs: string[]
  args: string[]
  /** The chat's working directory (composition fills it from the launch directory). */
  cwd: string
  /** The sealed child environment (composition fills it from the agent environment). */
  env: Record<string, string>
  envToDelete?: readonly string[]
  /** Orca permission choice; 'own' launches with zcode's own saved mode. */
  permissionMode?: AgentChatPermissionChoice
  /** Open on the chosen model to avoid a first-turn switch. */
  model: ZcodeLaunchModel | null
  /** The provider session a resume continues; null creates a new session. */
  resumeSessionId: string | null
  /** Set when that resume continues a rewind fork, so the open reports a forked chain link. */
  forkedFromKey?: string
  /** Provider tables and app-version env the spawn must carry (agent env additions). */
  providerEnv: Record<string, string>
  /** A bot's standing instructions for this chat, written where ZCode reads them before it opens;
   *  null for any other chat. */
  instructions: string | null
  /** A bot's own tools, as the servers of the session ZCode opens; empty for any other chat and
   *  for one that may only read. */
  mcpServers: readonly ZcodeSessionMcpServer[]
  /** How the session may only read (a bot's look-around or tidy-up); null: it isn't read-only. */
  readOnly: ReadOnlySessionMode | null
}

/** One zcode app-server frame bound to the Orca session it belongs to. */
export type ZcodeStructuredSessionEvent =
  | {
      type: 'notification'
      sessionId: string
      method: string
      params: unknown
    }
  | { type: 'server-request'; sessionId: string; method: string; params: unknown }
  | { type: 'provider-frame'; sessionId: string; kind: string; payload: unknown }
  | StructuredAgentSessionLifecycleEvent
  | { type: 'ended'; sessionId: string; reason: string }

export type ZcodeStructuredSessionDeps = {
  acquire: StructuredAgentSessionAcquireInput
  generation: string
  launch: ZcodeStructuredLaunch
  logger?: StructuredAgentSessionLogger
  now: () => number
  requestTimeoutMs: number | null
  onEvent: (event: ZcodeStructuredSessionEvent) => void
  /** The provider session id a resume continues; null creates a new session. */
  resumeSessionId: string | null
  /** Orca's plan credentials for the account push and runtime-header asks, read at start. */
  credentials: ZcodeChatCredentials | null
  forceClose: (sessionId: string, reason: string) => void
  onSettled: (settlement: ZcodeSendSettlement) => void
}

export type ZcodeStructuredSessionAdapterDeps = {
  resolveLaunch: (input: StructuredLaunchRequest) => Promise<ZcodeStructuredLaunch>
  /** Command settings the chat launch honors; disposable forks launch with the same program. */
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  /** The resolved agent environment disposable forks run under (base + per-agent overlay). */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Resting chats' `/` skills, probed over disposable backends the registration owns. */
  atRestCommands?: StructuredAgentSessionAtRestCommands
  /** Independent text tasks (chat naming) over isolated-home disposable backends. */
  namingRuns?: ZcodeNamingRuns
  onEvent?: (event: ZcodeStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
  /** The plan credentials runtime-header asks are answered with; null declines them. */
  resolveChatCredentials: () => Promise<ZcodeChatCredentials | null>
  readProcessStartTime?: (pid: number) => Promise<number | null>
  mintLinkId?: () => string
  mintAcquisitionGeneration?: () => string
  now?: () => number
  requestTimeoutMs?: number
  /** The provider's exact receipt or explicit refusal for a send admitted earlier. */
  onDispatchSettledLate?: (
    settlement: {
      sessionId: string
      clientMessageId: string
    } & (
      | { providerIdentity: AgentJournalItemIdentity }
      | { state: 'unknown'; reason: string }
      | ({ state: 'rejected' } & AgentJournalDispatchRejection)
    )
  ) => void | Promise<void>
}

export type ZcodeSession = {
  events?: StructuredAgentSessionEventSink
  connection: ZcodeAppServerConnection
  ended: boolean
  exitObservedAt?: number
  fence: number
  acquisitionGeneration: string
  /** zcode's own session id (`sess_...`); also the provider handle's nativeId. */
  providerSessionId: string
  /** The command/env this child launched with. */
  launch: ZcodeStructuredLaunch
}

export function mintZcodeAcquisitionGeneration(deps: ZcodeStructuredSessionAdapterDeps): string {
  return deps.mintAcquisitionGeneration?.() ?? randomUUID()
}

export function requireLiveZcodeSession(
  sessions: Map<string, ZcodeSession>,
  sessionId: string
): ZcodeSession {
  const session = sessions.get(sessionId)
  if (!session || session.ended) {
    throw new Error(`no live zcode app-server for session ${sessionId}`)
  }
  return session
}
