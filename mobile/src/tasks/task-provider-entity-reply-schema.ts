import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/validation/zod-salvage'
import {
  prCount,
  prFlag,
  prNullableText,
  prText
} from '../source-control/review/github-operations/github-pr-entity-reply-schema'

// Require unguarded consumer fields and salvage guarded members; reuse session combinators to keep absence semantics aligned.

/** Where a private picture can be read for a while, by the address in the text. */
export function signedImageUrls(name: string) {
  return salvagedOptional(name, z.record(z.string(), z.string()))
}

// Comments need id/body; reactions require only count because GitHub and GitLab disagree on content vocabulary.
export const detailCommentSchema = z.looseObject({
  id: z.union([z.string(), z.number().finite()]),
  author: prText('author'),
  authorAvatarUrl: prText('authorAvatarUrl'),
  user: salvagedOptional('user', z.looseObject({ displayName: prText('displayName') })),
  isBot: prFlag('isBot'),
  viewerDidAuthor: prFlag('viewerDidAuthor'),
  body: z.string(),
  bodyImageUrls: signedImageUrls('bodyImageUrls'),
  createdAt: prText('createdAt'),
  url: prText('url'),
  reactions: salvagedOptional(
    'reactions',
    salvagingArray(z.looseObject({ content: prText('content'), count: z.number().finite() }))
  ),
  path: prText('path'),
  line: prCount('line'),
  startLine: prCount('startLine'),
  threadId: prText('threadId'),
  isResolved: prFlag('isResolved'),
  hiddenReason: prText('hiddenReason')
})

export const detailCommentListSchema = salvagingArray(detailCommentSchema)

// Both check producers use name/status unguarded; keep status open because they differ in case and vocabulary.
export const detailCheckListSchema = salvagingArray(
  z.looseObject({
    name: z.string(),
    status: z.string(),
    conclusion: prNullableText('conclusion'),
    url: prNullableText('url')
  })
)

// Only explicit ok: false fails; preserve optional fields and fall back on malformed error text.
export const taskMutationEnvelopeSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error')
})

// An unreadable returned comment leaves the caller’s local echo in place.
export const taskCommentWriteEnvelopeSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error'),
  comment: salvagedOptional('comment', detailCommentSchema)
})
