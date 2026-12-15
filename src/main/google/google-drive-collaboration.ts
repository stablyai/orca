// Replies to existing Drive comment threads; the file and comment are explicit, opaque ids.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { DriveCommentWriteView } from '../../shared/google/google-drive-collaboration-types'
import { parseGoogleJson, type GoogleApi } from './google-api-client'
import { DRIVE, requireDriveRef } from './google-drive-files'

const ReplySchema = lazyZodSchema(() => z.object({ id: z.string() }))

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
