import * as z from 'zod'
import { salvagedOptional } from '../../../../../src/shared/validation/zod-salvage'

// No ok member means the host’s legacy unstructured success.
export type GitHubPrMutationStatus =
  | { readonly structured: false }
  | {
      readonly structured: true
      readonly ok: unknown
      readonly error: unknown
      readonly commentId?: number
      readonly queued?: boolean
    }

/** The comment a write created; hosts send it so the phone can find it in the list it reads next. */
export const createdCommentSchema = salvagedOptional('comment', z.looseObject({ id: z.number() }))

// Require presence of ok, not its type: callers compare it to true and safely inspect string/object errors.
const mutationStatusEnvelopeSchema = z
  .looseObject({
    ok: z.unknown(),
    error: z.unknown().optional(),
    comment: createdCommentSchema,
    // A merge the host only put in a merge queue; older hosts leave it out.
    queued: salvagedOptional('queued', z.boolean())
  })
  .transform((reply): GitHubPrMutationStatus => ({
    structured: true,
    ok: reply.ok,
    error: reply.error,
    commentId: reply.comment?.id,
    queued: reply.queued
  }))

// Keep the envelope arm first; other payloads, including void, retain legacy unstructured-success semantics.
const mutationVoidSchema = z
  .unknown()
  .transform((): GitHubPrMutationStatus => ({ structured: false }))

export const githubPrMutationStatusSchemas = [
  mutationStatusEnvelopeSchema,
  mutationVoidSchema
] as const

// Require a boolean so protocol drift cannot look like an ordinary declined mutation.
export const githubPrMutationConfirmationSchema = z.boolean()
