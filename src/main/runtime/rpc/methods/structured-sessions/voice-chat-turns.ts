import { randomUUID } from 'node:crypto'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionMessageSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { VoiceTaskStatus } from '../../../../../shared/agent-session/live-voice'
import { getAgentSessionAttachmentStore } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { mintAgentSessionOperationId } from '../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { RpcContext } from '../../core'
import { sendStructuredAgentSessionForClient } from './conversation/structured-agent-session-send-compatibility'
import { structuredCallerFor } from './creation/structured-agent-session-gate'
import type { VoiceChat } from './voice-chat'

/** What the call's client needs of the voice chat: its photos in, its work shown and stopped. */
export function voiceChatTurns(ctx: RpcContext, { host, sessionId }: VoiceChat) {
  const caller = structuredCallerFor(ctx)
  let shown: { turnItemId: string; id: string } | undefined

  async function sendPhoto(jpeg: string, cancelled: AbortSignal): Promise<boolean> {
    const store = getAgentSessionAttachmentStore()
    if (!store) {
      return false
    }
    const content = Buffer.from(jpeg, 'base64')
    const { callerKey } = caller
    const { uploadId } = await store.startUpload({
      callerKey,
      sessionId,
      name: 'voice-photo.jpg',
      byteLength: content.length
    })
    await store.appendBytes({ callerKey, uploadId }, 0, content)
    const { path } = await store.commitUpload({ callerKey, uploadId })
    if (cancelled.aborted) {
      return false
    }
    const sent = await sendStructuredAgentSessionForClient(
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: host.deps.store.getConversation(sessionId)!.currentFence,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [
            { type: 'image-ref', path },
            { type: 'text', text: 'Here is my photo.' }
          ]
        }
      }),
      // The call's start request is long over; its signal must not cut this send short.
      { ...ctx, signal: undefined }
    )
    return sent.ok
  }

  async function work(): Promise<VoiceTaskStatus | undefined> {
    const current = await host.currentWork(sessionId)
    const attention = current?.hasActionablePrompt()
    if (!attention && !current?.working()) {
      shown = undefined
      return undefined
    }
    const turnItemId = current?.activeTurn()?.item.itemId ?? ''
    const id = (shown?.turnItemId === turnItemId && shown?.id) || randomUUID()
    shown = { turnItemId, id }
    return { id, phase: attention ? 'attention' : 'working' }
  }

  async function cancel(id: string): Promise<void> {
    const row = (await host.currentWork(sessionId))?.activeTurn()?.item
    const turnId = row && readAgentJournalTurn(row.body)?.turnId
    if (!turnId || shown?.id !== id || shown.turnItemId !== row.itemId) {
      return
    }
    const fields = { turnId }
    await host.cancel(caller, {
      ...fields,
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: host.deps.store.getConversation(sessionId)!.currentFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId,
          fields
        })
      }
    })
  }

  return { sendPhoto, work, cancel }
}
