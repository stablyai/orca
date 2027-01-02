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

export function createLessonDraft(
  lesson: BotSharedLesson,
  validBotIds: ReadonlySet<string>
): BotSharedLessonDraft {
  return {
    title: lesson.title,
    whenToUse: lesson.whenToUse,
    body: lesson.body,
    targetBotIds: dedupeBotIds(lesson.targetBotIds).filter((id) => validBotIds.has(id))
  }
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
