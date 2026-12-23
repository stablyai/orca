import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  VoiceCallAnswerResult,
  VoiceCallEndResult,
  VoiceCallListResult,
  VoiceCallStartResult
} from '../../shared/voice-call/voice-call-types'

function explainMissingMethod(error: unknown): unknown {
  return error instanceof RuntimeClientError && error.code === 'method_not_found'
    ? new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support native voice calls yet. Update Orca on the host and try again.'
      )
    : error
}

async function callMethod<T>(
  client: HandlerContext['client'],
  method: string,
  params?: unknown
): Promise<RuntimeRpcSuccess<T>> {
  try {
    return params === undefined
      ? await client.call<T>(method)
      : await client.call<T>(method, params)
  } catch (error) {
    throw explainMissingMethod(error)
  }
}

export function formatVoiceCallList(result: VoiceCallListResult): string {
  if (result.calls.length === 0) {
    return 'No voice calls.'
  }
  return result.calls
    .map((call) => {
      const direction = call.direction === 'inbound' ? 'incoming' : 'outgoing'
      const title = call.title ? ` (${call.title})` : ''
      return `${call.callId}\t${call.status}\t${direction}\t${call.from}${title}`
    })
    .join('\n')
}

export const VOICE_CALL_HANDLERS: Record<string, CommandHandler> = {
  'voice-call ring': async ({ flags, client, json }) => {
    const title = getOptionalStringFlag(flags, 'title')
    const message = getOptionalStringFlag(flags, 'message')
    const session = getOptionalStringFlag(flags, 'session')
    const worktree = getOptionalStringFlag(flags, 'worktree')
    const bot = getOptionalStringFlag(flags, 'bot')
    const response = await callMethod<VoiceCallStartResult>(client, 'voiceCall.start', {
      direction: 'inbound',
      from: getRequiredStringFlag(flags, 'from'),
      ...(title ? { title } : {}),
      ...(message ? { message } : {}),
      ...(worktree ? { worktreeId: worktree } : {}),
      ...(bot ? { botName: bot } : {}),
      ...(session ? { sessionId: session } : {})
    })
    printResult(
      response,
      json,
      (value) =>
        `Ringing the owner: call ${value.call.callId} from ${value.call.from}${value.call.title ? ` (${value.call.title})` : ''}.`
    )
  },
  'voice-call answer': async ({ flags, client, json }) => {
    const callId = getRequiredStringFlag(flags, 'call')
    const decline = flags.get('decline') === true
    const reason = getOptionalStringFlag(flags, 'reason')
    const response = await callMethod<VoiceCallAnswerResult>(client, 'voiceCall.answer', {
      callId,
      action: decline ? 'decline' : 'accept',
      ...(reason ? { reason } : {})
    })
    if (!response.result.call) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Call ${callId} is not ringing, so it cannot be ${decline ? 'declined' : 'accepted'}.`
      )
    }
    printResult(
      response,
      json,
      (value) => `${value.call?.status === 'active' ? 'Accepted' : 'Declined'} call ${callId}.`
    )
  },
  'voice-call hangup': async ({ flags, client, json }) => {
    const callId = getRequiredStringFlag(flags, 'call')
    const reason = getOptionalStringFlag(flags, 'reason')
    const response = await callMethod<VoiceCallEndResult>(client, 'voiceCall.end', {
      callId,
      ...(reason ? { reason } : {})
    })
    if (!response.result.call) {
      throw new RuntimeClientError('invalid_argument', `Call ${callId} has already ended.`)
    }
    printResult(
      response,
      json,
      () => `Ended call ${callId}.`
    )
  },
  'voice-call list': async ({ flags, client, json }) => {
    const response = await callMethod<VoiceCallListResult>(client, 'voiceCall.list', {
      includeEnded: flags.get('all') === true
    })
    printResult(response, json, formatVoiceCallList)
  }
}
