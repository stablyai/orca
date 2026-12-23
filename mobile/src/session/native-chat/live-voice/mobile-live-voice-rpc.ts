import { voiceTaskStatus } from '../../../../../src/shared/agent-session/live-voice'
import {
  photoStatus,
  type FrameRequest
} from '../../../../../src/shared/agent-session/live-voice-frame'
import * as z from 'zod'
import { defineRpcOperation, runRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

const method = 'agentSession.voiceConversation'
const startOperation = defineRpcOperation({
  name: 'agentSession.voiceConversation.start',
  method,
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'voice-answer',
    z.object({
      sdp: z.string().max(65_536).startsWith('v=0'),
      chatSessionId: z.string().optional()
    })
  )
})
const pollOperation = defineRpcOperation({
  name: 'agentSession.voiceConversation.poll',
  method,
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'voice-transcripts',
    z.object({
      task: voiceTaskStatus.optional(),
      photo: photoStatus.optional(),
      transcripts: z.array(
        z.object({
          role: z.enum(['user', 'assistant']),
          text: z.string(),
          open: z.literal(true).optional()
        })
      )
    })
  )
})
const stopOperation = defineRpcOperation({
  name: 'agentSession.voiceConversation.stop',
  method,
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('voice-stopped', z.object({}))
})

export function mobileLiveVoiceRpc(client: RpcClient, sessionId: string, callId: string) {
  const ids = { sessionId, callId }
  return {
    start: (sdp: string) =>
      runRpcOperation(
        client,
        startOperation,
        { ...ids, action: 'start', sdp },
        {
          timeoutMs: 45_000,
          budgetSpansConnect: true,
          failWhenDisconnected: true
        }
      ),
    frame: (params: FrameRequest) =>
      runRpcOperation(
        client,
        pollOperation,
        { ...ids, ...params },
        { timeoutMs: 7000, budgetSpansConnect: true, failWhenDisconnected: true }
      ),
    cancelTask: (id: string) =>
      runRpcOperation(
        client,
        pollOperation,
        { ...ids, action: 'cancelTask', id },
        { timeoutMs: 4000, failWhenDisconnected: true, budgetSpansConnect: true }
      ),
    poll: () =>
      runRpcOperation(
        client,
        pollOperation,
        { ...ids, action: 'poll' },
        {
          timeoutMs: 4_000,
          budgetSpansConnect: true,
          failWhenDisconnected: true
        }
      ),
    stop: (reason?: string) =>
      runRpcOperation(
        client,
        stopOperation,
        { ...ids, action: 'stop', ...(reason ? { reason } : {}) },
        {
          timeoutMs: 10_000,
          budgetSpansConnect: true
        }
      )
  }
}
