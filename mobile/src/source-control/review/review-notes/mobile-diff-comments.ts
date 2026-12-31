import type {
  DiffComment,
  DiffReviewScope
} from '../../../../../src/shared/file-review/diff-comment-types'
import { createDeliveredDiffCommentMatcher } from '../../../../../src/shared/file-review/diff-comment-mutation'
import { DiffCommentSchema } from '../../../../../src/shared/file-review/diff-comment-schema'
import { formatDiffComments } from '#shared/file-review/diff-comments-format'
import { isRecord } from '../../../../../src/shared/validation/record'
import type { LineRange } from '../diff-state/mobile-diff-line-changes'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'

export type NewMobileDiffComment = {
  /** Stays the note's own through every try to save it, so changed words never leave a second copy. */
  id: string
  worktreeId: string
  filePath: string
  oldPath?: string
  /** Inclusive range start, below lineNumber; absent for a single line. */
  startLine?: number
  lineNumber: number
  /** Its lines as they were picked; an edit can have moved them since. */
  pickedAt?: LineRange
  body: string
  createdAt: number
  scope?: DiffReviewScope
  diffIdentity?: string
  unstagedDiffContentId?: string
}

export function newMobileDiffCommentId(): string {
  return `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function normalizeScope(value: unknown): DiffReviewScope | undefined {
  return value === 'unstaged' || value === 'staged' || value === 'branch' ? value : undefined
}

export function normalizeMobileDiffComments(value: unknown, worktreeId: string): DiffComment[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((candidate): DiffComment[] => {
    if (!isRecord(candidate)) {
      return []
    }
    const id = typeof candidate.id === 'string' ? candidate.id : ''
    const filePath = typeof candidate.filePath === 'string' ? candidate.filePath : ''
    const lineNumber = typeof candidate.lineNumber === 'number' ? candidate.lineNumber : Number.NaN
    const body = typeof candidate.body === 'string' ? candidate.body.trim() : ''
    const createdAt = typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now()
    if (!id || !filePath || !body) {
      return []
    }
    return hostAcceptedNote({
      id,
      worktreeId: typeof candidate.worktreeId === 'string' ? candidate.worktreeId : worktreeId,
      filePath,
      source: candidate.source === 'markdown' ? 'markdown' : 'diff',
      selectedText: typeof candidate.selectedText === 'string' ? candidate.selectedText : undefined,
      startLine: typeof candidate.startLine === 'number' ? candidate.startLine : undefined,
      lineNumber,
      countsFileLines: candidate.countsFileLines === true ? true : undefined,
      body,
      createdAt,
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : undefined,
      sentAt: typeof candidate.sentAt === 'number' ? candidate.sentAt : undefined,
      scope: normalizeScope(candidate.scope),
      oldPath: typeof candidate.oldPath === 'string' ? candidate.oldPath : undefined,
      diffIdentity: typeof candidate.diffIdentity === 'string' ? candidate.diffIdentity : undefined,
      unstagedDiffContentId:
        typeof candidate.unstagedDiffContentId === 'string'
          ? candidate.unstagedDiffContentId
          : undefined,
      side: 'modified'
    })
  })
}

// Why: the host refuses a note list holding any note its schema rejects, so keep only notes it accepts.
function hostAcceptedNote(comment: DiffComment): DiffComment[] {
  return DiffCommentSchema.safeParse(comment).success ? [comment] : []
}

function createMobileDiffComment(id: string, input: NewMobileDiffComment): DiffComment | null {
  const body = input.body.trim()
  if (!body) {
    return null
  }
  const [comment] = hostAcceptedNote({
    id,
    worktreeId: input.worktreeId,
    filePath: input.filePath,
    oldPath: input.oldPath,
    source: 'diff',
    ...(input.startLine !== undefined && input.startLine < input.lineNumber
      ? { startLine: input.startLine }
      : {}),
    lineNumber: input.lineNumber,
    body,
    createdAt: input.createdAt,
    scope: input.scope,
    diffIdentity: input.diffIdentity,
    unstagedDiffContentId: input.unstagedDiffContentId,
    side: 'modified'
  })
  return comment ?? null
}

// New notes whose save lost its answer, by id: their lines and latest words. The computer may hold them, so the
// same words on the same lines picked again go under the same id and can't be there twice.
const unanswered = new Map<string, string>()

function unansweredKey(note: NewMobileDiffComment): string {
  const { worktreeId, filePath, scope, startLine, lineNumber, pickedAt, body } = note
  const { startLine: from, line } = pickedAt ?? {
    startLine: startLine ?? lineNumber,
    line: lineNumber
  }
  return JSON.stringify([worktreeId, filePath, scope, from, line, body.trim()])
}

/** The id a new note waits under for its lost answer. */
export function unansweredNoteId(input: NewMobileDiffComment): string | null {
  const key = unansweredKey(input)
  return [...unanswered].find(([, waiting]) => waiting === key)?.[0] ?? null
}

/** Adds a new note and saves the list; null when there is nothing to save. */
export async function saveNewMobileDiffComment(
  comments: readonly DiffComment[],
  input: NewMobileDiffComment,
  save: (comments: DiffComment[]) => Promise<void>
): Promise<DiffComment | null> {
  const id = unansweredNoteId(input) ?? input.id
  const comment = createMobileDiffComment(id, input)
  if (!comment) {
    return null
  }
  // An earlier save got through: the note takes its words and moves to where its lines are now.
  const saved = comments.find((known) => known.id === id)
  const { startLine, lineNumber, body, diffIdentity, unstagedDiffContentId } = comment
  const note = saved
    ? {
        ...saved,
        startLine,
        lineNumber,
        diffIdentity,
        unstagedDiffContentId,
        ...(saved.body === body ? {} : { body, updatedAt: input.createdAt, sentAt: undefined })
      }
    : comment
  try {
    await save(
      saved ? comments.map((known) => (known === saved ? note : known)) : [...comments, note]
    )
  } catch (error) {
    if (isRpcDeliveryUnknown(error) || unanswered.has(id)) {
      unanswered.set(id, unansweredKey(input))
    }
    throw error
  }
  unanswered.delete(id)
  return note
}

/** Whether a note this save added is missing from the list the host answered with. */
export function droppedAddedMobileDiffComment(
  base: readonly DiffComment[],
  sent: readonly DiffComment[],
  saved: readonly DiffComment[]
): boolean {
  const known = new Set([...base, ...saved].map((comment) => comment.id))
  return sent.some((comment) => !known.has(comment.id))
}

export function removeMobileDiffComments(
  comments: readonly DiffComment[],
  ids: ReadonlySet<string>
): DiffComment[] {
  if (ids.size === 0) {
    return [...comments]
  }
  return comments.filter((comment) => !ids.has(comment.id))
}

export function removeDeliveredMobileDiffComments(
  comments: readonly DiffComment[],
  delivered: readonly DiffComment[]
): DiffComment[] {
  const wasDelivered = createDeliveredDiffCommentMatcher(delivered)
  return comments.filter((comment) => !wasDelivered(comment))
}

function withoutCodeExcerpt(comment: DiffComment): DiffComment {
  return comment.source === 'markdown' ? comment : { ...comment, selectedText: undefined }
}

/** For text the phone types into a terminal: a shell there would run each line of code. */
export function formatDiffCommentsForTyping(comments: readonly DiffComment[]): string {
  return formatDiffComments(comments.map(withoutCodeExcerpt))
}

export function sendableMobileDiffComments(
  comments: readonly DiffComment[],
  sendingIds: ReadonlySet<string>
): DiffComment[] {
  return comments.filter((comment) => !comment.sentAt && !sendingIds.has(comment.id))
}
