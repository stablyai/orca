import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

export const SESSION_ARCHIVE_MANIFEST_VERSION = 1
export const SESSION_ARCHIVE_MANIFEST_FILE = 'manifest.json'
export const SESSION_ARCHIVE_BUNDLE_FILE = 'repo.bundle'
export const SESSION_ARCHIVE_TRANSCRIPT_DIR = 'transcript'

/** One turn of a worker, packed at its turn fence: enough to continue it on another host. Written last. */
export const SessionArchiveManifest = lazyZodSchema(() => {
  const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
  // A full object id, SHA-1 or SHA-256: never an option or a revision expression.
  const objectId = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
  const pathSegment = z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,255}$/)
    .refine((segment) => segment !== '.' && segment !== '..')
  // `/`-separated, relative, no empty or dot segments.
  const relativePath = z
    .string()
    .min(1)
    .refine((path) => path.split('/').every((segment) => pathSegment.safeParse(segment).success))
  return z.object({
    version: z.literal(SESSION_ARCHIVE_MANIFEST_VERSION),
    /** The archive root's own id, so two hosts can tell whether they share it. */
    rootId: z.string().min(1),
    taskId: z.string().min(1),
    dispatchId: z.string().min(1),
    /** The move generation the packing host held; a restore of an older one is refused. */
    generation: z.number().int().nonnegative(),
    turn: z.number().int().nonnegative(),
    packedAt: z.string().min(1),
    launch: z.object({
      agent: z.string().min(1),
      model: z.string().nullable(),
      effort: z.string().nullable(),
      /** The coordinator's account reference, never a credential. */
      accountRef: z.string().nullable(),
      /** The agent's own launch flags (permission mode, model); a resume elsewhere launches with them. */
      agentArgs: z.string().nullable().optional()
    }),
    /** Null for a workspace move's own archive, which carries files and no conversation. */
    providerSessionId: z.string().min(1).nullable(),
    providerSessionKey: z.enum(['session_id', 'conversation_id']).nullable(),
    /** What the archive rebuilds: a git worktree (absent: one), or a plain folder's files. */
    workspace: z.enum(['worktree', 'folder']).optional(),
    cwd: z.string().min(1),
    /** The project selector the worker was started with; a target names it unless told otherwise. */
    repoSelector: z.string().min(1).nullable(),
    repo: z.object({
      branch: z.string().nullable(),
      head: objectId,
      /** What the bundle is cut against; the target fetches it from its own origin when missing. */
      base: z.object({
        ref: z
          .string()
          .regex(/^[A-Za-z0-9._/-]+$/)
          .refine((ref) => !ref.startsWith('-') && !ref.includes('..'))
          .nullable(),
        sha: objectId.nullable()
      }),
      /** Commit of tracked and untracked, non-ignored files on top of `head`; null when the tree was clean. */
      snapshot: objectId.nullable(),
      tree: objectId,
      /** False when `head` is the base and there is no snapshot: nothing to carry. */
      bundled: z.boolean(),
      /** Untracked paths left out of the snapshot (secret-looking or too large); the resumed agent is told. */
      excluded: z.array(z.string()),
      uncarried: z.array(z.string())
    }),
    transcript: z
      .object({
        root: z.enum(['claude-projects', 'codex-sessions']),
        /** sha256 of the transcript file: with the tree, tells an unchanged turn apart. */
        digest: sha256,
        files: z.array(
          z.object({
            /** Name in the archive's transcript folder. */
            archived: pathSegment,
            /** Path under the agent's history root with the cwd bucket removed (Claude) or kept (Codex, date-keyed). */
            relative: relativePath
          })
        )
      })
      .nullable(),
    /** Coordinator mail the worker had not taken when it was packed; ids dedupe on import. */
    unsentMail: z.array(z.object({ id: z.string(), subject: z.string(), body: z.string() })),
    files: z.array(
      z.object({
        /** Path under the turn folder, with `/` separators. */
        path: relativePath,
        sha256,
        bytes: z.number().int().nonnegative()
      })
    )
  })
})

export type SessionArchiveManifest = z.infer<typeof SessionArchiveManifest>
/** An archive that carries a conversation: every worker turn, and a chat move's. */
export type ConversationArchiveManifest = SessionArchiveManifest & {
  providerSessionId: string
  providerSessionKey: NonNullable<SessionArchiveManifest['providerSessionKey']>
  transcript: NonNullable<SessionArchiveManifest['transcript']>
}
export type SessionArchiveTranscriptFile = NonNullable<
  SessionArchiveManifest['transcript']
>['files'][number]
export type SessionArchiveFile = SessionArchiveManifest['files'][number]
