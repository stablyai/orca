import type { OrchestrationDb } from '../db/orchestration-db'
import type { MessageRow } from '../db/orchestration-records'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { remoteRunHomeUnreachable } from '../../rpc/methods/orchestration/routing'
import { sendRemoteMessage } from './send-remote'
import { replySubject } from '../../../../shared/orchestration/mailbox/reply-subject'

/** Reply to mirrored remote-Run mail only at its home, through this pane's own Dispatch link. */
export async function replyToRemoteRunHome(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  params: { body: string; from?: string; run?: string }
  senderUnverified: (from: string, paneKey: string) => boolean
  signal?: AbortSignal
}) {
  const { runtime, db, original, params } = args
  const from = params.from ?? original.to_handle
  const paneKey = runtime.parts.records.getTerminalPaneKey(from)
  const attachment = paneKey ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey) : undefined
  if (
    !paneKey ||
    !attachment ||
    attachment.home_run_id !== original.run_id ||
    // Another worker in the same Run cannot answer this Dispatch's mail.
    original.to_handle !== `dispatch:${attachment.dispatch_id}`
  ) {
    throw remoteRunHomeUnreachable(db, original.run_id)
  }
  const subject = replySubject(original.subject)
  const sent = await sendRemoteMessage({
    params: {
      from,
      subject,
      body: params.body,
      threadId: original.thread_id ?? original.id,
      ...(params.run ? { run: params.run } : {})
    },
    runtime,
    db,
    from,
    senderUnverified: args.senderUnverified(from, paneKey),
    senderPaneKey: paneKey,
    remoteAttachment: attachment,
    processIncarnation: runtime.parts.records.getTerminalProcessIncarnation(from) ?? undefined,
    signal: args.signal,
    replyTo: original.id
  })
  db.inbox.markAsRead([original.id], { kind: 'reply' })
  // Preserve message: every shipped CLI reads its reply id there.
  return { message: { id: sent.relay.messageId, subject }, ...sent }
}
