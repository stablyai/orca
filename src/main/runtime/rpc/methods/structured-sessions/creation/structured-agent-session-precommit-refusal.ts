// Convert the entire pre-attach span to coded no-effects refusal, including code-less failures such as unresolved workspace/store/host.
// Transport-like throws cannot distinguish those failures from lost answers and invite stranded or duplicate chats.

import {
  AGENT_SESSION_WIRE_REFUSAL_CODES,
  agentSessionRefusalError,
  agentSessionRefusalFromReference,
  isAgentSessionRefusalError,
  refuse,
  refuseUnclassified,
  type AgentSessionWireRefusal,
  type AgentSessionWireRefusalCode
} from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionCreateAdmissionRefusal } from '../../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import { AgentConversationCopyError } from '../../../../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { wslOfflineOf } from '../../../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { tuiAgentDisplayName } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { wslBridgeOfflineSentence } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { AGENT_COPY_DISABLED_MESSAGE } from '#shared/agent-launch/catalog/agent-copies'
import { errorMessage } from '../../../../../../shared/errors/error-message'

export type StructuredCreateRefused = { refusal: AgentSessionWireRefusal }

/** Code-less pre-commit failure maps to the existing unsupported refusal; older clients would not understand a more specific new code. */
const UNCODED_PRECOMMIT_REFUSAL_CODE: AgentSessionWireRefusalCode =
  'structured_agent_session_unsupported'

function wireRefusalCode(error: unknown): AgentSessionWireRefusalCode | null {
  const candidates = [
    error instanceof Error && 'code' in error ? (error as { code: unknown }).code : undefined,
    errorMessage(error)
  ]
  for (const candidate of candidates) {
    if (
      typeof candidate === 'string' &&
      (AGENT_SESSION_WIRE_REFUSAL_CODES as readonly string[]).includes(candidate)
    ) {
      return candidate as AgentSessionWireRefusalCode
    }
  }
  return null
}

function wslOfflineDetails(error: unknown) {
  const wslOffline = wslOfflineOf(error)
  return wslOffline ? { reason: 'launchPreparationFailed' as const, wslOffline } : null
}

// Released phones show a refusal's message as it is, so it goes out without the code.
const offlineSentence = (error: unknown): string => wslBridgeOfflineSentence(errorMessage(error))

/** A code-less offline refusal reads to clients as an unreachable host; the coded one names the reason. */
export function rethrowWslOfflineCoded(error: unknown): never {
  const offline = wslOfflineDetails(error)
  throw offline
    ? agentSessionRefusalError('agent_session_operation_invalid', offline, offlineSentence(error))
    : error
}

const PRECOMMIT_REFUSAL_MESSAGE = 'Orca cannot open a structured agent chat for this workspace.'

function precommitRefusal(error: unknown, agent?: string): AgentSessionWireRefusal {
  // A refusal the host raised keeps its situation; a bare code names none.
  if (isAgentSessionRefusalError(error)) {
    if (error.refusal.details?.reason === 'agentCopyMissing') {
      return error.refusal
    }
    if (error.refusal.details?.reason === 'agentCopyDisabled') {
      return {
        ...error.refusal,
        message: AGENT_COPY_DISABLED_MESSAGE,
        createAttemptRefusedBeforeCommit: true
      }
    }
    const refusal = agentSessionRefusalFromReference(
      error.refusal,
      error.cause instanceof AgentConversationCopyError
        ? error.cause.message
        : PRECOMMIT_REFUSAL_MESSAGE
    )
    return error.cause instanceof AgentConversationCopyError &&
      error.refusal.createAttemptRefusedBeforeCommit
      ? { ...refusal, createAttemptRefusedBeforeCommit: true }
      : refusal
  }
  const offline = wslOfflineDetails(error)
  if (offline) {
    return refuse('agent_session_operation_invalid', offline, offlineSentence(error))
  }
  const code = wireRefusalCode(error)
  if (code) {
    return refuseUnclassified(code, PRECOMMIT_REFUSAL_MESSAGE)
  }
  // Log code-less faults while returning compatibility refusal; no structured situation means no reason field.
  console.warn('[agent-session] create refused before it committed anything', error)
  const agentName = agent ? tuiAgentDisplayName(agent) : null
  return refuseUnclassified(
    UNCODED_PRECOMMIT_REFUSAL_CODE,
    agentName
      ? `${agentName} chat could not be started. Try again.`
      : 'The chat could not be started. Try again.'
  )
}

/** Convert throws only before attach; afterward failure cannot prove no session exists. Preserve explicit refusals unchanged. */
export async function resolveUncommittedStructuredCreate<TPrepared>(
  prepare: () => Promise<TPrepared | StructuredCreateRefused>,
  agent?: string
): Promise<TPrepared | StructuredCreateRefused> {
  try {
    return await prepare()
  } catch (error) {
    const refusal = precommitRefusal(error, agent)
    return {
      refusal: isAgentSessionCreateAdmissionRefusal(refusal)
        ? { ...refusal, createAttemptRefusedBeforeCommit: true }
        : refusal
    }
  }
}
