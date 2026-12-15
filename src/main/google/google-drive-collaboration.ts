// Replies to existing Drive comment threads; the file and comment are explicit, opaque ids.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { DriveCommentWriteView } from '../../shared/google/google-drive-collaboration-types'
import { parseGoogleJson, type GoogleApi } from './google-api-client'
import { DRIVE, requireDriveRef } from './google-drive-files'

const ReplySchema = lazyZodSchema(() => z.object({ id: z.string() }))
const ResolvedReplySchema = lazyZodSchema(() =>
  z.object({ id: z.string(), action: z.literal('resolve') })
)

export async function replyToDriveComment(
  api: GoogleApi,
  args: { ref: string; commentId: string; text: string }
): Promise<DriveCommentWriteView> {
  const ref = requireDriveRef(args.ref)
  const url = new URL(
    `${DRIVE}/files/${encodeURIComponent(ref.id)}/comments/${encodeURIComponent(args.commentId)}/replies`
  )
  url.searchParams.set('fields', 'id')
  const reply = await api.send(
    'drive',
    {
      method: 'POST',
      url: url.toString(),
      headers: ref.headers,
      json: { content: args.text }
    },
    parseGoogleJson(ReplySchema)
  )
  return {
    account: api.email,
    fileId: ref.id,
    commentId: args.commentId,
    replyId: reply.id,
    done: 'Replied'
  }
}

/** Resolving a Drive comment creates an action reply; `comment.resolved` is read-only. */
export async function resolveDriveComment(
  api: GoogleApi,
  args: { ref: string; commentId: string; askedBy?: string | null }
): Promise<DriveCommentWriteView> {
  const ref = requireDriveRef(args.ref)
  const url = new URL(
    `${DRIVE}/files/${encodeURIComponent(ref.id)}/comments/${encodeURIComponent(args.commentId)}/replies`
  )
  url.searchParams.set('fields', 'id,action')
  const reply = await api.send(
    'drive',
    {
      method: 'POST',
      url: url.toString(),
      headers: ref.headers,
      json: { action: 'resolve', ...(args.askedBy ? { content: args.askedBy } : {}) }
    },
    parseGoogleJson(ResolvedReplySchema)
  )
  return {
    account: api.email,
    fileId: ref.id,
    commentId: args.commentId,
    replyId: reply.id,
    done: 'Resolved'
  }
}
