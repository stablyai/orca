import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  VoiceCallAnswerResult,
  VoiceCallEndResult,
  VoiceCallListResult,
  VoiceCallStartResult,
  VoiceCallTarget
} from '../../../../shared/voice-call/voice-call-types'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'

/** Calls a local runtime RPC from the desktop renderer, optionally under a mutation receipt. */
export async function callVoiceCallRuntime<T>(
  method: string,
  params?: unknown,
  orchestrationRequestId?: string
): Promise<T> {
  const response = await window.api.runtime.call({
    method,
    ...(params !== undefined ? { params } : {}),
    ...(orchestrationRequestId
      ? {
          orchestration: {
            contractVersion: ORCHESTRATION_CONTRACT_VERSION,
            requestId: orchestrationRequestId
          }
        }
      : {})
  })
  return unwrapRuntimeRpcResult<T>(response)
}

export function startOutboundVoiceCall(target: VoiceCallTarget): Promise<VoiceCallStartResult> {
  return callVoiceCallRuntime<VoiceCallStartResult>('voiceCall.start', {
    direction: 'outbound',
    from: 'You',
    title: target.label,
    target,
    ...(target.sessionId ? { sessionId: target.sessionId } : {}),
    ...(target.worktreeId ? { worktreeId: target.worktreeId } : {}),
    ...(target.botName ? { botName: target.botName } : {})
  })
}

export function answerVoiceCall(
  callId: string,
  action: 'accept' | 'decline',
  reason?: string
): Promise<VoiceCallAnswerResult> {
  return callVoiceCallRuntime<VoiceCallAnswerResult>('voiceCall.answer', {
    callId,
    action,
    ...(reason ? { reason } : {})
  })
}

export function endVoiceCall(callId: string, reason?: string): Promise<VoiceCallEndResult> {
  return callVoiceCallRuntime<VoiceCallEndResult>('voiceCall.end', {
    callId,
    ...(reason ? { reason } : {})
  })
}

export function listVoiceCalls(includeEnded = false): Promise<VoiceCallListResult> {
  return callVoiceCallRuntime<VoiceCallListResult>('voiceCall.list', { includeEnded })
}
