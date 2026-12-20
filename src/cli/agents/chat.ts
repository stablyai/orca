import { createPublicKey, verify } from 'node:crypto'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  canonicalTurnOriginMessage,
  type SignedTurnOriginAttestation
} from '../../shared/agent-session/journal/agent-session-message-origin'

type ChatRenameResult = { name: string | null; applied: boolean }
type ChatNoticeResult = { sessionId: string; id: string; itemId: string; deduped: boolean }
type ChatTurnOriginResult = {
  sessionId: string
  publicKey: string
  attestation: SignedTurnOriginAttestation | null
}

function resolveSessionId(flags: Map<string, string | boolean>, isRemote: boolean): string {
  // An empty --session must not fall back to this chat; the injected id is local-only.
  const rawSessionId =
    getPresentNonBlankStringFlag(flags, 'session') ??
    (isRemote ? undefined : readInjectedAgentSessionId())
  if (!rawSessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      isRemote
        ? 'Missing required --session: on a paired host, name the chat by its session id.'
        : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
    )
  }
  // Accept copied chat tab IDs and the `orca_session_id:` address `orca agent list` prints.
  const reference = normalizeAgentReference(rawSessionId)
  return parseOrcaSessionAddress(reference) ?? reference
}

function verifyOriginSignature(
  attestation: SignedTurnOriginAttestation,
  expectedPublicKey: string
): boolean {
  if (attestation.algorithm !== 'ed25519' || attestation.publicKey !== expectedPublicKey) {
    return false
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(expectedPublicKey, 'base64'),
      format: 'der',
      type: 'spki'
    })
    return verify(
      null,
      Buffer.from(canonicalTurnOriginMessage(attestation.payload), 'utf8'),
      publicKey,
      Buffer.from(attestation.signature, 'base64')
    )
  } catch {
    return false
  }
}

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const sessionId = resolveSessionId(flags, client.isRemote)
    const result = await client
      .call<ChatRenameResult>('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat notice': async ({ flags, client, cwd, json }) => {
    const sessionId = resolveSessionId(flags, client.isRemote)
    const text = await readTextOrFileFlag(flags, cwd, 'text', true)
    if (!text || !text.trim()) {
      throw new RuntimeClientError('invalid_argument', 'Missing --text or --text-file')
    }
    const id = getPresentStringFlag(flags, 'id')
    const label = getOptionalStringFlag(flags, 'label')
    const result = await client
      .call<ChatNoticeResult>('agentSession.notice', {
        sessionId,
        text,
        ...(id ? { id } : {}),
        ...(label ? { label } : {})
      })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    printResult(result, json, (value) =>
      value.deduped
        ? `Notice already recorded (${value.id}) in ${value.sessionId}.`
        : `Posted notice (${value.id}) to ${value.sessionId}.`
    )
  },
  'chat origin': async ({ flags, client, json }) => {
    const sessionId = resolveSessionId(flags, client.isRemote)
    const result = await client
      .call<ChatTurnOriginResult>('agentSession.turnOrigin', { sessionId })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    const { attestation, publicKey } = result.result
    const verified = attestation ? verifyOriginSignature(attestation, publicKey) : false
    if (flags.has('verify') && (!attestation || !verified)) {
      throw new RuntimeClientError(
        'invalid_argument',
        attestation
          ? 'Turn origin signature verification failed.'
          : `No active turn origin recorded for ${sessionId}.`
      )
    }
    const output = {
      ...result,
      result: { ...result.result, signatureValid: verified }
    }
    printResult(output, json, (value) => {
      if (!value.attestation) {
        return `No turn origin recorded yet for ${value.sessionId}.`
      }
      const { origin, sender } = value.attestation.payload
      const who = sender.name ?? sender.kind
      return `origin: ${origin}  sender: ${who}${sender.verified ? ' (verified)' : ''}  signature: ${value.signatureValid ? 'valid' : 'invalid'}`
    })
  }
}

// The host answers with bare wire codes; say what they mean for this command.
function explainRenameRefusal(error: unknown, sessionId: string): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required') {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    error.code === 'method_not_found'
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
