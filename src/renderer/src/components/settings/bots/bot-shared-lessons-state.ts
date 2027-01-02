import {
  BOT_SHARED_LESSON_LIMITS,
  compareSharedLessons,
  dedupeBotIds,
  type BotSharedLesson
} from '#shared/bots/lessons/bot-shared-lesson'

export type BotSharedLessonDraft = {
  title: string
  whenToUse: string
  body: string
  targetBotIds: string[]
}

export type BotSharedLessonUserEdit = {
  baseUpdatedAt: string
  baseDraft: BotSharedLessonDraft
  draft: BotSharedLessonDraft
}

type ResolvedSharedLessonEditor = {
  draft: BotSharedLessonDraft
  isDirty: boolean
  hasRevisionConflict: boolean
}

function reconcileLessonDraftTargets(
  draft: BotSharedLessonDraft,
  validBotIds: ReadonlySet<string> | null
): BotSharedLessonDraft {
  if (validBotIds === null) {
    return draft
  }
  const nextIds = draft.targetBotIds.filter((id) => validBotIds.has(id))
  if (nextIds.length === draft.targetBotIds.length) {
    return draft
  }
  return { ...draft, targetBotIds: nextIds }
}

function areLessonDraftsEqual(left: BotSharedLessonDraft, right: BotSharedLessonDraft): boolean {
  return (
    left.title === right.title &&
    left.whenToUse === right.whenToUse &&
    left.body === right.body &&
    left.targetBotIds.length === right.targetBotIds.length &&
    left.targetBotIds.every((id, index) => id === right.targetBotIds[index])
  )
}

export function createLessonDraft(
  lesson: BotSharedLesson,
  validBotIds: ReadonlySet<string> | null
): BotSharedLessonDraft {
  const deduped = dedupeBotIds(lesson.targetBotIds)
  return {
    title: lesson.title,
    whenToUse: lesson.whenToUse,
    body: lesson.body,
    targetBotIds: validBotIds === null ? deduped : deduped.filter((id) => validBotIds.has(id))
  }
}

/** Derives live editor fields without effects: clean editors follow incoming revisions and deleted bots are pruned without dropping unsaved text. */
export function resolveSharedLessonEditorState(
  lesson: BotSharedLesson,
  userEdit: BotSharedLessonUserEdit | null,
  validBotIds: ReadonlySet<string> | null
): ResolvedSharedLessonEditor {
  if (userEdit === null) {
    return {
      draft: createLessonDraft(lesson, validBotIds),
      isDirty: false,
      hasRevisionConflict: false
    }
  }
  const draft = reconcileLessonDraftTargets(userEdit.draft, validBotIds)
  const base = reconcileLessonDraftTargets(userEdit.baseDraft, validBotIds)
  return {
    draft,
    isDirty: !areLessonDraftsEqual(draft, base),
    hasRevisionConflict: lesson.updatedAt !== userEdit.baseUpdatedAt
  }
}

export function applyLessonEditorChange(
  lesson: BotSharedLesson,
  current: BotSharedLessonUserEdit | null,
  validBotIds: ReadonlySet<string> | null,
  transform: (draft: BotSharedLessonDraft) => BotSharedLessonDraft
): BotSharedLessonUserEdit | null {
  const baseDraft = current
    ? reconcileLessonDraftTargets(current.baseDraft, validBotIds)
    : createLessonDraft(lesson, validBotIds)
  const baseUpdatedAt = current ? current.baseUpdatedAt : lesson.updatedAt
  const currentDraft = current ? reconcileLessonDraftTargets(current.draft, validBotIds) : baseDraft
  const nextDraft = transform(currentDraft)
  if (baseUpdatedAt === lesson.updatedAt && areLessonDraftsEqual(nextDraft, baseDraft)) {
    return null
  }
  return { baseUpdatedAt, baseDraft, draft: nextDraft }
}

export function toggleLessonTargetBot(
  draft: BotSharedLessonDraft,
  botId: string
): BotSharedLessonDraft {
  const exists = draft.targetBotIds.includes(botId)
  const targetBotIds = exists
    ? draft.targetBotIds.filter((id) => id !== botId)
    : dedupeBotIds([...draft.targetBotIds, botId])
  return { ...draft, targetBotIds }
}

export function canSaveLessonDraft(draft: BotSharedLessonDraft, requireTargets: boolean): boolean {
  const title = draft.title.trim()
  const whenToUse = draft.whenToUse.trim()
  const body = draft.body.trim()
  if (
    !title ||
    title.length > BOT_SHARED_LESSON_LIMITS.title ||
    !whenToUse ||
    whenToUse.length > BOT_SHARED_LESSON_LIMITS.whenToUse ||
    !body ||
    body.length > BOT_SHARED_LESSON_LIMITS.body
  ) {
    return false
  }
  return !requireTargets || draft.targetBotIds.length > 0
}

export type BotCatalogLoadStatus = 'loading' | 'loaded' | 'error'

export function resolveBotCatalogLoadStatus(
  listed: boolean,
  failed: boolean,
  retrying: boolean
): BotCatalogLoadStatus {
  if (listed) {
    return 'loaded'
  }
  if (failed && !retrying) {
    return 'error'
  }
  return 'loading'
}

export function shouldShowSharedLessonsInitialLoading(
  loading: boolean,
  hasLoaded: boolean
): boolean {
  return loading && !hasLoaded
}

export function clearEditingLessonId(current: string | null, lessonId: string): string | null {
  return current === lessonId ? null : current
}

export function addBusyLessonId(
  busyIds: ReadonlySet<string>,
  lessonId: string
): ReadonlySet<string> {
  if (busyIds.has(lessonId)) {
    return busyIds
  }
  const next = new Set(busyIds)
  next.add(lessonId)
  return next
}

export function removeBusyLessonId(
  busyIds: ReadonlySet<string>,
  lessonId: string
): ReadonlySet<string> {
  if (!busyIds.has(lessonId)) {
    return busyIds
  }
  const next = new Set(busyIds)
  next.delete(lessonId)
  return next
}

export function partitionSharedLessons(lessons: readonly BotSharedLesson[]): {
  pending: BotSharedLesson[]
  approved: BotSharedLesson[]
} {
  const sorted = [...lessons].sort(compareSharedLessons)
  return {
    pending: sorted.filter((lesson) => lesson.status === 'pending'),
    approved: sorted.filter((lesson) => lesson.status === 'approved')
  }
}

export function upsertSharedLesson(
  lessons: readonly BotSharedLesson[],
  updated: BotSharedLesson
): BotSharedLesson[] {
  const rest = lessons.filter((entry) => entry.id !== updated.id)
  return [...rest, updated].sort(compareSharedLessons)
}

type LatestRequestGuard = {
  next: () => number
  isCurrent: (token: number) => boolean
  dispose: () => void
}

/** Rejects out-of-order async replies and any reply arriving after unmount. */
export function createLatestRequestGuard(): LatestRequestGuard {
  let seq = 0
  let disposed = false
  return {
    next: () => {
      seq += 1
      return seq
    },
    isCurrent: (token: number) => !disposed && token === seq,
    dispose: () => {
      disposed = true
      seq += 1
    }
  }
}
