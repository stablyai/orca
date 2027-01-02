import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import {
  BOT_SHARED_LESSON_LIMITS,
  BOT_SHARED_LESSON_STATUSES,
  compareSharedLessons,
  dedupeBotIds,
  isActiveSharedLessonStatus,
  type BotSharedLesson,
  type BotSharedLessonStatus
} from '#shared/bots/lessons/bot-shared-lesson'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { BotSharedLessonError } from './bot-shared-lesson-error'

const StoredProvenanceSchema = lazyZodSchema(() =>
  z.object({
    sourceBotId: z.string().min(1),
    sourceBotName: z.string().optional(),
    learnedAt: z.string().min(1),
    sourceTask: z.string().optional(),
    sourceItemId: z.union([z.string(), z.number()]).optional()
  })
)

const StoredLessonSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    title: z.string().min(1),
    body: z.string().min(1),
    whenToUse: z.string().min(1),
    status: z.enum(BOT_SHARED_LESSON_STATUSES),
    targetBotIds: z.array(z.string()),
    provenance: StoredProvenanceSchema,
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    approvedAt: z.string().optional(),
    declinedAt: z.string().optional(),
    withdrawnAt: z.string().optional()
  })
)

const StoredLessonsFileSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    lessons: z.array(StoredLessonSchema)
  })
)

function cloneLesson(lesson: BotSharedLesson): BotSharedLesson {
  return {
    ...lesson,
    targetBotIds: [...lesson.targetBotIds],
    provenance: { ...lesson.provenance }
  }
}

function pruneTerminalLessons(lessons: readonly BotSharedLesson[]): BotSharedLesson[] {
  const active: BotSharedLesson[] = []
  const terminal: BotSharedLesson[] = []
  for (const lesson of lessons) {
    if (isActiveSharedLessonStatus(lesson.status)) {
      active.push(lesson)
    } else {
      terminal.push(lesson)
    }
  }
  if (terminal.length <= BOT_SHARED_LESSON_LIMITS.maxTerminalLessons) {
    return [...active, ...terminal]
  }
  terminal.sort(compareSharedLessons)
  return [...active, ...terminal.slice(0, BOT_SHARED_LESSON_LIMITS.maxTerminalLessons)]
}

function validateRequiredField(raw: string, max: number, label: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new BotSharedLessonError('invalid_argument', `${label} is required.`)
  }
  if (trimmed.length > max) {
    throw new BotSharedLessonError(
      'invalid_argument',
      `${label} must be at most ${max} characters.`
    )
  }
  return trimmed
}

function validateOptionalTask(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return undefined
  }
  if (trimmed.length > BOT_SHARED_LESSON_LIMITS.sourceTask) {
    throw new BotSharedLessonError(
      'invalid_argument',
      `sourceTask must be at most ${BOT_SHARED_LESSON_LIMITS.sourceTask} characters.`
    )
  }
  return trimmed
}

function validateOptionalItemId(raw: string | number | undefined): string | number | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw <= 0) {
      throw new BotSharedLessonError('invalid_argument', 'sourceItemId must be a positive integer.')
    }
    return raw
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return undefined
  }
  if (trimmed.length > BOT_SHARED_LESSON_LIMITS.sourceItemId) {
    throw new BotSharedLessonError(
      'invalid_argument',
      `sourceItemId must be at most ${BOT_SHARED_LESSON_LIMITS.sourceItemId} characters.`
    )
  }
  return trimmed
}

export class BotSharedLessonStore {
  private loaded: readonly BotSharedLesson[] | null = null
  private path = ''

  constructor(private readonly file: () => string) {}

  async load(): Promise<void> {
    const path = this.file()
    if (path !== this.path) {
      this.loaded = null
      this.path = path
    }
    if (this.loaded !== null) {
      return
    }
    this.loaded = await readFile(path, 'utf8').then(
      (text) => StoredLessonsFileSchema.parse(JSON.parse(text)).lessons,
      (error: unknown) => {
        if (isFileMissing(error)) {
          return []
        }
        throw error
      }
    )
  }

  all(): readonly BotSharedLesson[] {
    return this.loaded ?? []
  }

  async save(lessons: readonly BotSharedLesson[]): Promise<void> {
    const next = lessons.map(cloneLesson)
    // Reload on failure so disk and memory never diverge.
    this.loaded = null
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    await writeFileDurable(
      durableWriteTempPath(this.path),
      this.path,
      JSON.stringify({ v: 1, lessons: next }),
      0o600
    )
    this.loaded = next
  }
}

type SharedLessonBotSummary = {
  id: string
  name: string
}

type ProposeSharedLessonInput = {
  title: string
  body: string
  whenToUse: string
  sourceBotId: string
  sourceBotName?: string
  targetBotIds?: readonly string[]
  sourceTask?: string
  sourceItemId?: string | number
}

type ListSharedLessonsFilter = {
  status?: BotSharedLessonStatus
  targetBotId?: string
  sourceBotId?: string
}

type ApproveSharedLessonInput = {
  lessonId: string
  targetBotIds: readonly string[]
  title?: string
  body?: string
  whenToUse?: string
}

type UpdateSharedLessonInput = {
  lessonId: string
  title?: string
  body?: string
  whenToUse?: string
  targetBotIds?: readonly string[]
}

export class BotSharedLessons {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly deps: {
      store: BotSharedLessonStore
      bots: () => readonly SharedLessonBotSummary[]
      changed: () => void
      now?: () => Date
    }
  ) {}

  propose(input: ProposeSharedLessonInput): Promise<BotSharedLesson> {
    return this.serialized(async () => {
      const existing = this.deps.store.all()
      const activeCount = existing.filter((entry) =>
        isActiveSharedLessonStatus(entry.status)
      ).length
      if (activeCount >= BOT_SHARED_LESSON_LIMITS.maxLessons) {
        throw new BotSharedLessonError(
          'invalid_argument',
          `Shared lessons limit (${BOT_SHARED_LESSON_LIMITS.maxLessons}) reached.`
        )
      }
      const title = validateRequiredField(input.title, BOT_SHARED_LESSON_LIMITS.title, 'Title')
      const body = validateRequiredField(input.body, BOT_SHARED_LESSON_LIMITS.body, 'Body')
      const whenToUse = validateRequiredField(
        input.whenToUse,
        BOT_SHARED_LESSON_LIMITS.whenToUse,
        'When to use'
      )
      const sourceBotId = validateRequiredField(input.sourceBotId, 128, 'Source bot')
      const sourceTask = validateOptionalTask(input.sourceTask)
      const sourceItemId = validateOptionalItemId(input.sourceItemId)
      const sourceBot = this.deps.bots().find((bot) => bot.id === sourceBotId)
      const sourceBotName = input.sourceBotName?.trim() || sourceBot?.name
      const nowIso = this.nowIso()
      const lesson: BotSharedLesson = {
        id: `les_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
        title,
        body,
        whenToUse,
        status: 'pending',
        targetBotIds: dedupeBotIds(input.targetBotIds ?? []),
        provenance: {
          sourceBotId,
          ...(sourceBotName ? { sourceBotName } : {}),
          learnedAt: nowIso,
          ...(sourceTask ? { sourceTask } : {}),
          ...(sourceItemId !== undefined ? { sourceItemId } : {})
        },
        createdAt: nowIso,
        updatedAt: nowIso
      }
      await this.deps.store.save(pruneTerminalLessons([...existing, lesson]))
      this.deps.changed()
      return cloneLesson(lesson)
    })
  }

  list(filter: ListSharedLessonsFilter = {}): Promise<BotSharedLesson[]> {
    return this.serialized(async () => {
      const matches = this.deps.store.all().filter((lesson) => {
        if (filter.status && lesson.status !== filter.status) {
          return false
        }
        if (filter.targetBotId && !lesson.targetBotIds.includes(filter.targetBotId)) {
          return false
        }
        if (filter.sourceBotId && lesson.provenance.sourceBotId !== filter.sourceBotId) {
          return false
        }
        return true
      })
      return matches.map(cloneLesson).sort(compareSharedLessons)
    })
  }

  listApprovedForBot(botId: string): Promise<BotSharedLesson[]> {
    return this.list({ status: 'approved', targetBotId: botId })
  }

  get(lessonId: string): Promise<BotSharedLesson | null> {
    return this.serialized(async () => {
      const found = this.deps.store.all().find((lesson) => lesson.id === lessonId)
      return found ? cloneLesson(found) : null
    })
  }

  getApprovedForBot(lessonId: string, botId: string): Promise<BotSharedLesson | null> {
    return this.serialized(async () => {
      const found = this.deps.store
        .all()
        .find(
          (lesson) =>
            lesson.id === lessonId &&
            lesson.status === 'approved' &&
            lesson.targetBotIds.includes(botId)
        )
      return found ? cloneLesson(found) : null
    })
  }

  approve(input: ApproveSharedLessonInput): Promise<BotSharedLesson> {
    return this.serialized(async () => {
      const current = this.requireLesson(input.lessonId)
      if (current.status !== 'pending') {
        throw new BotSharedLessonError(
          'conflict',
          `Cannot approve a lesson with status "${current.status}".`
        )
      }
      const targetBotIds = this.validateKnownTargetBots(input.targetBotIds, true)
      const nowIso = this.nowIso()
      const updated: BotSharedLesson = {
        ...current,
        title:
          input.title !== undefined
            ? validateRequiredField(input.title, BOT_SHARED_LESSON_LIMITS.title, 'Title')
            : current.title,
        body:
          input.body !== undefined
            ? validateRequiredField(input.body, BOT_SHARED_LESSON_LIMITS.body, 'Body')
            : current.body,
        whenToUse:
          input.whenToUse !== undefined
            ? validateRequiredField(
                input.whenToUse,
                BOT_SHARED_LESSON_LIMITS.whenToUse,
                'When to use'
              )
            : current.whenToUse,
        targetBotIds,
        status: 'approved',
        approvedAt: nowIso,
        updatedAt: nowIso
      }
      await this.replaceLesson(updated)
      return cloneLesson(updated)
    })
  }

  decline(lessonId: string): Promise<BotSharedLesson> {
    return this.serialized(async () => {
      const current = this.requireLesson(lessonId)
      if (current.status !== 'pending') {
        throw new BotSharedLessonError(
          'conflict',
          `Cannot decline a lesson with status "${current.status}".`
        )
      }
      const nowIso = this.nowIso()
      const updated: BotSharedLesson = {
        ...current,
        status: 'declined',
        declinedAt: nowIso,
        updatedAt: nowIso
      }
      await this.replaceLesson(updated)
      return cloneLesson(updated)
    })
  }

  update(input: UpdateSharedLessonInput): Promise<BotSharedLesson> {
    return this.serialized(async () => {
      const current = this.requireLesson(input.lessonId)
      if (current.status !== 'pending' && current.status !== 'approved') {
        throw new BotSharedLessonError(
          'conflict',
          `Cannot edit a lesson with status "${current.status}".`
        )
      }
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.whenToUse === undefined &&
        input.targetBotIds === undefined
      ) {
        throw new BotSharedLessonError('invalid_argument', 'Provide at least one field to update.')
      }
      const targetBotIds =
        input.targetBotIds !== undefined
          ? this.validateKnownTargetBots(input.targetBotIds, current.status === 'approved')
          : current.targetBotIds
      const nowIso = this.nowIso()
      const updated: BotSharedLesson = {
        ...current,
        title:
          input.title !== undefined
            ? validateRequiredField(input.title, BOT_SHARED_LESSON_LIMITS.title, 'Title')
            : current.title,
        body:
          input.body !== undefined
            ? validateRequiredField(input.body, BOT_SHARED_LESSON_LIMITS.body, 'Body')
            : current.body,
        whenToUse:
          input.whenToUse !== undefined
            ? validateRequiredField(
                input.whenToUse,
                BOT_SHARED_LESSON_LIMITS.whenToUse,
                'When to use'
              )
            : current.whenToUse,
        targetBotIds,
        updatedAt: nowIso
      }
      await this.replaceLesson(updated)
      return cloneLesson(updated)
    })
  }

  withdraw(lessonId: string): Promise<BotSharedLesson> {
    return this.serialized(async () => {
      const current = this.requireLesson(lessonId)
      if (current.status !== 'approved') {
        throw new BotSharedLessonError(
          'conflict',
          `Cannot withdraw a lesson with status "${current.status}".`
        )
      }
      const nowIso = this.nowIso()
      const updated: BotSharedLesson = {
        ...current,
        status: 'withdrawn',
        withdrawnAt: nowIso,
        updatedAt: nowIso
      }
      await this.replaceLesson(updated)
      return cloneLesson(updated)
    })
  }

  private nowIso(): string {
    return (this.deps.now?.() ?? new Date()).toISOString()
  }

  private requireLesson(lessonId: string): BotSharedLesson {
    const found = this.deps.store.all().find((lesson) => lesson.id === lessonId)
    if (!found) {
      throw new BotSharedLessonError('not_found', 'Shared lesson not found.')
    }
    return found
  }

  private validateKnownTargetBots(rawIds: readonly string[], requireNonEmpty: boolean): string[] {
    const deduped = dedupeBotIds(rawIds)
    if (requireNonEmpty && deduped.length === 0) {
      throw new BotSharedLessonError(
        'invalid_argument',
        'Select at least one bot to receive this lesson.'
      )
    }
    const known = new Set(this.deps.bots().map((bot) => bot.id))
    const unknown = deduped.filter((botId) => !known.has(botId))
    if (unknown.length > 0) {
      throw new BotSharedLessonError(
        'invalid_argument',
        `Unknown target bot id: ${unknown.join(', ')}`
      )
    }
    return deduped
  }

  private async replaceLesson(updated: BotSharedLesson): Promise<void> {
    const next = this.deps.store.all().map((entry) => (entry.id === updated.id ? updated : entry))
    await this.deps.store.save(pruneTerminalLessons(next))
    this.deps.changed()
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      await this.deps.store.load()
      return operation()
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}
