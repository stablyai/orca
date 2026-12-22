import { randomUUID } from 'node:crypto'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionLifecycleEvent
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredLaunchRequest } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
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
  forceClose: (sessionId: string, reason: string) => void
  onSettled: (settlement: ZcodeSendSettlement) => void
}

export type ZcodeStructuredSessionAdapterDeps = {
  resolveLaunch: (input: StructuredLaunchRequest) => Promise<ZcodeStructuredLaunch>
  onEvent?: (event: ZcodeStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
  readProcessStartTime?: (pid: number) => Promise<number | null>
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
