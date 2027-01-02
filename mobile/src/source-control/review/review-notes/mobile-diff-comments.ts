import type {
  DiffComment,
  DiffReviewScope
} from '../../../../../src/shared/file-review/diff-comment-types'
import { createDeliveredDiffCommentMatcher } from '../../../../../src/shared/file-review/diff-comment-mutation'
import type { DiffCommentDeliverySnapshot } from '../../../../../src/shared/file-review/diff-comment-delivery-snapshot'
import { DiffCommentSchema } from '../../../../../src/shared/file-review/diff-comment-schema'
import { AiReviewNoteTagSchema } from '#shared/ai-review/ai-review-schema'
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

// Keep the first-line rule in sync with comment-body-indent. Importing that module
// here splits the PR composer into another web chunk beyond the released shell limit.
const MARKDOWN_BLOCK_OPENING_PATTERN =
  /\n|^(?: {0,3}(?:#{1,6}[ \t]|>|(?:[-+*]|\d{1,9}[.)])[ \t]|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)| {4}| {0,3}\t)/

/** Trim a plain comment. Keep indentation that opens a Markdown block, such as a 4-space code line. */
export function mobileDiffNoteBody(body: string): string {
  const withoutLeadingBlankLines = body.replace(/^(?:[ \t]*\r?\n)+/, '')
  const firstLine = withoutLeadingBlankLines.split(/\r?\n/, 1)[0]
  return MARKDOWN_BLOCK_OPENING_PATTERN.test(firstLine)
    ? withoutLeadingBlankLines.trimEnd()
    : body.trim()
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
    const body = typeof candidate.body === 'string' ? mobileDiffNoteBody(candidate.body) : ''
    const createdAt = typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now()
    if (!id || !filePath || !body) {
      return []
    }
    return hostAcceptedNote({
      id,
      worktreeId: typeof candidate.worktreeId === 'string' ? candidate.worktreeId : worktreeId,
      filePath,
      source:
        candidate.source === 'markdown' || candidate.source === 'diff'
          ? candidate.source
          : undefined,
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
      // Sent text and delivery checks include the review tag, so it must survive this rebuild.
      aiReview: AiReviewNoteTagSchema.safeParse(candidate.aiReview).data,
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
  const body = mobileDiffNoteBody(input.body)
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

// New notes whose save lost its answer: the id each try waits under, by its lines and words. The computer may hold
// them, so the same words on the same lines picked again go under the same id and can't be there twice.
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
  return unanswered.get(unansweredKey(input)) ?? null
}

/** Saves a changed note list; resolves with the list the computer answered, if it did. */
export type SaveMobileDiffComments = (
  comments: DiffComment[],
  /** What the change was made to; the notes on screen unless given. */
  base?: readonly DiffComment[]
) => Promise<readonly DiffComment[] | undefined>

/** The list with the new note, or with the copy an earlier save got through brought up to date. */
function withNewNote(
  comments: readonly DiffComment[],
  fresh: DiffComment
): { note: DiffComment; comments: DiffComment[] } {
  const saved = comments.find((known) => known.id === fresh.id)
  if (!saved) {
    return { note: fresh, comments: [...comments, fresh] }
  }
  const { startLine, lineNumber, body, createdAt, diffIdentity, unstagedDiffContentId } = fresh
  const note = {
    ...saved,
    startLine,
    lineNumber,
    diffIdentity,
    unstagedDiffContentId,
    ...(saved.body === body ? {} : { body, updatedAt: createdAt, sentAt: undefined })
  }
  return { note, comments: comments.map((known) => (known === saved ? note : known)) }
}

/** Adds a new note and saves the list; null when there is nothing to save. */
export async function saveNewMobileDiffComment(
  comments: readonly DiffComment[],
  input: NewMobileDiffComment,
  save: SaveMobileDiffComments
): Promise<DiffComment | null> {
  const key = unansweredKey(input)
  const id = unanswered.get(key) ?? input.id
  const fresh = createMobileDiffComment(id, input)
  if (!fresh) {
    return null
  }
  let next = withNewNote(comments, fresh)
  try {
    const answered = await save(next.comments)
    const held = answered?.find((known) => known.id === id)
    // The computer had the note before this phone read it back, and a merge keeps the copy it has.
    if (
      answered &&
      held &&
      (held.body !== fresh.body ||
        held.lineNumber !== fresh.lineNumber ||
        held.startLine !== fresh.startLine)
    ) {
      next = withNewNote(answered, fresh)
      await save(next.comments, answered)
    }
  } catch (error) {
    if (isRpcDeliveryUnknown(error) || [...unanswered.values()].includes(id)) {
      unanswered.set(key, id)
    }
    throw error
  }
  for (const [tried, waiting] of unanswered) {
    if (waiting === id) {
      unanswered.delete(tried)
    }
  }
  return next.note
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

/**
 * Drops only notes unchanged since delivery. A note others joined stays whole here: the host hands it
 * over from its own newer copy, and a host without that cleanup keeps it to send again.
 */
export function removeDeliveredMobileDiffComments(
  comments: readonly DiffComment[],
  delivered: readonly DiffCommentDeliverySnapshot[]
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
