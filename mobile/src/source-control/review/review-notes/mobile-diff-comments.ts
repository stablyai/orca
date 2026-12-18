import type {
  DiffComment,
  DiffReviewScope
} from '../../../../../src/shared/file-review/diff-comment-types'
import { DiffCommentSchema } from '../../../../../src/shared/file-review/diff-comment-schema'
import { getDiffCommentSource } from '../../../../../src/shared/file-review/diff-comment-source'
import {
  mobileDiffReviewCommentMatchesItem,
  type MobileDiffReviewQueueItem
} from '../diff-state/mobile-diff-review-queue'

export type CreateMobileDiffCommentInput = {
  worktreeId: string
  filePath: string
  oldPath?: string
  /** Inclusive range start, below lineNumber; absent for a single line. */
  startLine?: number
  lineNumber: number
  body: string
  id: string
  createdAt: number
  scope?: DiffReviewScope
  diffIdentity?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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
      source:
        candidate.source === 'markdown' || candidate.source === 'file' ? candidate.source : 'diff',
      selectedText: typeof candidate.selectedText === 'string' ? candidate.selectedText : undefined,
      startLine: typeof candidate.startLine === 'number' ? candidate.startLine : undefined,
      lineNumber,
      body,
      createdAt,
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : undefined,
      sentAt: typeof candidate.sentAt === 'number' ? candidate.sentAt : undefined,
      scope: normalizeScope(candidate.scope),
      oldPath: typeof candidate.oldPath === 'string' ? candidate.oldPath : undefined,
      diffIdentity: typeof candidate.diffIdentity === 'string' ? candidate.diffIdentity : undefined,
      side: 'modified'
    })
  })
}

// Why: the host refuses a note list holding any note its schema rejects, so keep only notes it accepts.
function hostAcceptedNote(comment: DiffComment): DiffComment[] {
  return DiffCommentSchema.safeParse(comment).success ? [comment] : []
}

export function createMobileDiffComment(input: CreateMobileDiffCommentInput): DiffComment | null {
  const body = input.body.trim()
  if (!body) {
    return null
  }
  const [comment] = hostAcceptedNote({
    id: input.id,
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
    side: 'modified'
  })
  return comment ?? null
}

export function addMobileDiffComment(
  comments: readonly DiffComment[],
  input: CreateMobileDiffCommentInput
): { comments: DiffComment[]; comment: DiffComment | null } {
  const comment = createMobileDiffComment(input)
  if (!comment) {
    return { comments: [...comments], comment: null }
  }
  return { comments: [...comments, comment], comment }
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

function deliveredCommentMatches(comment: DiffComment, delivered: DiffComment): boolean {
  return (
    comment.id === delivered.id &&
    comment.body === delivered.body &&
    comment.filePath === delivered.filePath &&
    comment.lineNumber === delivered.lineNumber &&
    comment.selectedText === delivered.selectedText &&
    comment.source === delivered.source &&
    comment.startLine === delivered.startLine
  )
}

export function removeDeliveredMobileDiffComments(
  comments: readonly DiffComment[],
  delivered: readonly DiffComment[]
): DiffComment[] {
  if (delivered.length === 0) {
    return [...comments]
  }
  const deliveredById = new Map(delivered.map((comment) => [comment.id, comment]))
  return comments.filter((comment) => {
    const snapshot = deliveredById.get(comment.id)
    return (
      !snapshot ||
      getDiffCommentSource(comment) === 'file' ||
      !deliveredCommentMatches(comment, snapshot)
    )
  })
}

export function sendableMobileDiffComments(
  comments: readonly DiffComment[],
  sendingIds: ReadonlySet<string>
): DiffComment[] {
  return mobileDiffReviewNotes(comments).filter(
    (comment) => !comment.sentAt && !sendingIds.has(comment.id)
  )
}

export function mobileDiffReviewNotes(comments: readonly DiffComment[]): DiffComment[] {
  return comments.filter((comment) => getDiffCommentSource(comment) !== 'file')
}

/** The open file's notes by line, and which were written against an older version of its diff. */
export function mobileDiffReviewNotesForItem(
  comments: readonly DiffComment[],
  item: MobileDiffReviewQueueItem | null
): { commentsByLine: Map<number, DiffComment[]>; staleCommentIds: Set<string> } {
  const commentsByLine = new Map<number, DiffComment[]>()
  const staleCommentIds = new Set<string>()
  if (!item) {
    return { commentsByLine, staleCommentIds }
  }
  for (const comment of comments) {
    if (!mobileDiffReviewCommentMatchesItem(comment, item)) {
      continue
    }
    commentsByLine.set(comment.lineNumber, [
      ...(commentsByLine.get(comment.lineNumber) ?? []),
      comment
    ])
    if (comment.diffIdentity !== undefined && comment.diffIdentity !== item.diffIdentity) {
      staleCommentIds.add(comment.id)
    }
  }
  return { commentsByLine, staleCommentIds }
}
