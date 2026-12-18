// Replies to existing Drive comment threads; the file and comment are explicit, opaque ids.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  DriveCommentWriteView,
  DriveRevisionsView
} from '../../shared/google/google-drive-collaboration-types'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import { DRIVE, requireDriveRef } from './google-drive-files'

const ReplySchema = lazyZodSchema(() => z.object({ id: z.string() }))
const ResolvedReplySchema = lazyZodSchema(() =>
  z.object({ id: z.string(), action: z.literal('resolve') })
)

const RevisionsSchema = lazyZodSchema(() =>
  z.object({
    nextPageToken: z.string().optional(),
    revisions: z
      .array(
        z.object({
          id: z.string(),
          mimeType: z.string().optional(),
          modifiedTime: z.string().optional(),
          originalFilename: z.string().optional(),
          size: z.string().optional(),
          lastModifyingUser: z
            .object({
              displayName: z.string().optional(),
              emailAddress: z.string().optional()
            })
            .optional(),
          keepForever: z.boolean().optional()
        })
      )
      .default([])
  })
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

/** One bounded page, preserving Google's opaque cursor even when that page has no entries. */
export async function listDriveRevisions(
  api: GoogleApi,
  args: { ref: string; pageToken?: string; limit?: number }
): Promise<DriveRevisionsView> {
  const ref = requireDriveRef(args.ref)
  const url = new URL(`${DRIVE}/files/${encodeURIComponent(ref.id)}/revisions`)
  url.searchParams.set('pageSize', String(args.limit ?? 20))
  url.searchParams.set(
    'fields',
    'nextPageToken,revisions(id,mimeType,modifiedTime,originalFilename,size,lastModifyingUser(displayName,emailAddress),keepForever)'
  )
  if (args.pageToken) {
    url.searchParams.set('pageToken', args.pageToken)
  }
  const answer = await api.find(
    'drive',
    url.toString(),
    parseGoogleJson(RevisionsSchema),
    ref.headers
  )
  if (!answer) {
    throw new GoogleToolError(`No revision history for file ${ref.id} that ${api.email} can see.`)
  }
  return {
    account: api.email,
    fileId: ref.id,
    ref: ref.link ?? ref.id,
    revisions: answer.revisions.map((revision) => {
      const modifiedAt = revision.modifiedTime ? Date.parse(revision.modifiedTime) : Number.NaN
      const modifiedBy =
        revision.lastModifyingUser?.emailAddress || revision.lastModifyingUser?.displayName
      return {
        id: revision.id,
        ...(revision.mimeType ? { mimeType: revision.mimeType } : {}),
        ...(Number.isFinite(modifiedAt) ? { modifiedAt } : {}),
        ...(revision.originalFilename ? { originalFilename: revision.originalFilename } : {}),
        ...(revision.size !== undefined ? { size: revision.size } : {}),
        ...(modifiedBy ? { modifiedBy } : {}),
        ...(revision.keepForever !== undefined ? { keepForever: revision.keepForever } : {})
      }
    }),
    ...(answer.nextPageToken ? { nextPageToken: answer.nextPageToken } : {})
  }
}
