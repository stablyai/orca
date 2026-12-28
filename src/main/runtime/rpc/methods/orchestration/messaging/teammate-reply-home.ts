import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { queueTeammateMailHome } from '../../../../orchestration/federation/remote-owned/teammate-mail-send'
import { replySubject } from '#shared/orchestration/mailbox/reply-subject'

// Mail from a teammate on another host: the reply goes back through the Run's coordinator.
export function queueTeammateReplyHome(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  reply: { from?: string; body: string },
  original: MessageRow
): ReturnType<typeof queueTeammateMailHome> {
  const queued = queueTeammateMailHome(runtime, ctx, {
    from: reply.from,
    to: original.from_handle,
    type: 'status',
    localOnly: [],
    replyTo: original,
    mail: {
      subject: replySubject(original.subject),
      body: reply.body,
      threadId: original.thread_id ?? original.id
    }
  })
  if (queued) {
    runtime.parts.orchestration
      .getOrchestrationDb()
      .inbox.markAsRead([original.id], { kind: 'reply' })
  }
  return queued
}
