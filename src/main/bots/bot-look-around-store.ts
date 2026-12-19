// Each bot's look-around record on its host: runs, suggestions and the owner's Start and Dismiss.
// One file beside the profile, separate from the bot record, so a suggestion never rewrites a bot.
import { BotTidyUpSummarySchema } from '../../shared/bots/bot-tidy-up'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { SUGGESTION_SOURCES } from '../../shared/bots/bot-look-around'
import { backgroundRunSessionIds, EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'
import { lookFailureIsQuiet, usageLimitNotedBefore } from './bot-look-around-failures'
import { backgroundRunSlept } from './bot-background-run'

export function lookAroundStoreFile(userDataPath: string): string {
  return join(userDataPath, 'bot-look-around.json')
}

const SuggestionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    title: z.string(),
    why: z.string(),
    ask: z.string(),
    link: z.string().optional(),
    source: z.enum(SUGGESTION_SOURCES).optional().catch(undefined),
    createdAt: z.number(),
    runSessionId: z.string(),
    status: z.enum(['open', 'started', 'dismissed', 'replaced']),
    resolvedAt: z.number().optional()
  })
)

const RunSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    startedAt: z.number(),
    scheduledAt: z.number().optional().catch(undefined),
    endedAt: z.number().optional(),
    error: z.string().optional(),
    alerted: z.literal(true).optional(),
    asleep: z.literal(true).optional(),
    usageLimited: z
      .object({ resetsAt: z.number().optional(), accountId: z.string().max(200).optional() })
      .optional(),
    ephemeral: z.literal(true).optional()
  })
)

const BotLookSchema = lazyZodSchema(() =>
  z.object({
    armedAt: z.number().optional(),
    runs: z.array(RunSchema),
    pastSessionIds: z.array(z.string()).optional(),
    suggestions: z.array(SuggestionSchema),
    // Absent in a record written before dismissals were kept apart.
    dismissals: z
      .array(
        z.object({
          title: z.string(),
          key: z.string().optional(),
          link: z.string().optional(),
          at: z.number()
        })
      )
      .default([]),
    seenAt: z.number().optional(),
    tidyUp: z
      .object({
        runs: z.array(RunSchema),
        pastSessionIds: z.array(z.string()).optional(),
        through: z.number().optional(),
        firstFrom: z.number().optional(),
        checkedAt: z.number().optional(),
        last: BotTidyUpSummarySchema.optional().catch(undefined),
        offeredAt: z.number().optional()
      })
      .optional(),
    closeReviews: z
      .array(
        z.object({
          sourceSessionId: z.string(),
          sessionId: z.string(),
          startedAt: z.number(),
          inputVersion: z.string().max(64).optional(),
          status: z.enum(['pending', 'completed', 'failed']).optional(),
          settled: z.boolean().optional()
        })
      )
      .optional()
  })
)

const FileSchema = lazyZodSchema(() => z.object({ bots: z.record(z.string(), BotLookSchema) }))
const MAX_CLOSE_REVIEW_RESERVATIONS = 128

export type LookAroundStoreIo = {
  read: () => string | null
  write: (text: string) => Promise<void>
}

/** The path resolves on first use: the runtime is built before the profile directory is known. */
export function lookAroundFileIo(path: () => string): LookAroundStoreIo {
  return {
    read: () => {
      try {
        return readFileSync(path(), 'utf8')
      } catch {
        return null
      }
    },
    write: async (text) => {
      writeFileAtomically(path(), text, { mode: 0o600 })
    }
  }
}

export class BotLookAroundStore {
  private bots: Map<string, BotLookState> | null = null
  /** Each run's session to its bot; every chat read asks per session, so it is built once per change. */
  private runOwners: {
    look: Map<string, string>
    tidyUp: Map<string, string>
    closeReview: Map<string, string>
  } | null = null
  private writing: Promise<void> = Promise.resolve()
  private saveQueued = false

  constructor(
    private readonly io: LookAroundStoreIo,
    /** Called after each `update` that changed state; clients re-read Up next on it. `runSessions`:
     *  the sessions among the bot's look and tidy-up runs on one side of the change only. */
    private readonly onChange: (runSessions: ReadonlySet<string>) => void
  ) {}

  private all(): Map<string, BotLookState> {
    if (!this.bots) {
      const text = this.io.read()
      let parsed: z.infer<typeof FileSchema> | null = null
      try {
        parsed = text ? FileSchema.parse(JSON.parse(text)) : null
      } catch (error) {
        // Unreadable: start again rather than block the bot; suggestions are cheap to make again.
        console.warn('[bots] look-around record unreadable; starting it again', error)
      }
      this.bots = new Map(Object.entries(parsed?.bots ?? {}))
    }
    return this.bots
  }

  get(botId: string): BotLookState {
    return this.all().get(botId) ?? EMPTY_BOT_LOOK
  }

  /** The bot whose look-around run this session is; null for any other session. */
  botOfLook(sessionId: string): string | null {
    return this.owners().look.get(sessionId) ?? null
  }

  /** The bot whose Tidy-up run this session is; null for any other session. */
  botOfTidyUp(sessionId: string): string | null {
    return this.owners().tidyUp.get(sessionId) ?? null
  }

  botOfCloseReview(sessionId: string): string | null {
    return this.owners().closeReview.get(sessionId) ?? null
  }

  beginCloseReview(
    botId: string,
    sourceSessionId: string,
    inputVersion: string,
    sessionId: string,
    startedAt: number
  ): boolean {
    return this.update(botId, (state) => {
      const reviews = state.closeReviews ?? []
      const existing = reviews.filter((review) => review.sourceSessionId === sourceSessionId)
      const status = (review: (typeof reviews)[number]) =>
        review.status ?? (review.settled === true ? 'completed' : 'pending')
      if (
        existing.some(
          (review) => review.inputVersion === inputVersion && status(review) === 'completed'
        )
      ) {
        return { state, result: false }
      }
      if (existing.some((review) => status(review) === 'pending')) {
        return { state, result: false }
      }
      const retained = [...reviews]
      if (retained.length >= MAX_CLOSE_REVIEW_RESERVATIONS) {
        const oldestSettled = retained.findIndex((review) => status(review) !== 'pending')
        if (oldestSettled === -1) {
          return { state, result: false }
        }
        retained.splice(oldestSettled, 1)
      }
      return {
        state: {
          ...state,
          closeReviews: [
            ...retained,
            { sourceSessionId, sessionId, startedAt, inputVersion, status: 'pending' }
          ]
        },
        result: true
      }
    })
  }

  finishCloseReview(botId: string, sessionId: string, status: 'completed' | 'failed'): void {
    this.update(botId, (state) => {
      const reviews = state.closeReviews ?? []
      const index = reviews.findIndex((review) => review.sessionId === sessionId)
      if (
        index === -1 ||
        (reviews[index]?.status ?? (reviews[index]?.settled ? 'completed' : 'pending')) !==
          'pending'
      ) {
        return { state, result: undefined }
      }
      const next = [...reviews]
      next[index] = { ...next[index]!, status, settled: status === 'completed' }
      return { state: { ...state, closeReviews: next }, result: undefined }
    })
  }

  private owners(): {
    look: Map<string, string>
    tidyUp: Map<string, string>
    closeReview: Map<string, string>
  } {
    if (!this.runOwners) {
      const look = new Map<string, string>()
      const tidyUp = new Map<string, string>()
      const closeReview = new Map<string, string>()
      for (const [botId, state] of this.all()) {
        backgroundRunSessionIds(state).forEach((id) => look.set(id, botId))
        if (state.tidyUp) {
          backgroundRunSessionIds(state.tidyUp).forEach((id) => tidyUp.set(id, botId))
        }
        for (const review of state.closeReviews ?? []) {
          closeReview.set(review.sessionId, botId)
        }
      }
      this.runOwners = { look, tidyUp, closeReview }
    }
    return this.runOwners
  }

  /** A look's or a tidy-up's turn is no news when it succeeds, whatever it ended with (its owner
   *  hears through Up next or memory History), when the host slept during it (it is missed and
   *  tried again), when it fails under `lookFailureIsQuiet`, and when a look's usage limit follows
   *  another's; any other session's turn is news. */
  lookTurnIsQuiet(
    sessionId: string,
    outcome: 'success' | 'failure',
    usageLimited = false
  ): boolean {
    const look = this.botOfLook(sessionId)
    const tidy = look === null ? this.botOfTidyUp(sessionId) : null
    if (look === null && tidy === null && this.botOfCloseReview(sessionId) !== null) {
      return true
    }
    const runs = look !== null ? this.get(look) : tidy !== null ? this.get(tidy).tidyUp : undefined
    return (
      runs !== undefined &&
      (outcome === 'success' ||
        backgroundRunSlept(sessionId) ||
        lookFailureIsQuiet(runs, sessionId) ||
        (look !== null && usageLimited && usageLimitNotedBefore(runs.runs, sessionId)))
    )
  }

  /** Applies a change, saves it, and tells clients; unchanged state writes nothing. */
  update<T>(botId: string, change: (state: BotLookState) => { state: BotLookState; result: T }): T {
    const before = this.get(botId)
    const { state, result } = change(before)
    if (state !== before) {
      this.all().set(botId, state)
      this.runOwners = null
      this.save()
      this.onChange(changedRunSessions(before, state))
    }
    return result
  }

  forget(botId: string): void {
    if (this.all().delete(botId)) {
      this.runOwners = null
      this.save()
    }
  }

  /** Resolves once every change so far is on disk. */
  async flushed(): Promise<void> {
    await this.writing
    if (this.writeFailure !== null) {
      throw this.writeFailure
    }
  }

  private save(): void {
    // A write already queued but not started serialises the latest state, so it covers this change.
    if (this.saveQueued) {
      return
    }
    this.saveQueued = true
    this.writing = this.writing
      .then(() => {
        this.saveQueued = false
        this.writeFailure = null
        return this.io.write(JSON.stringify({ bots: Object.fromEntries(this.all()) }))
      })
      .catch((error: unknown) => {
        this.saveQueued = false
        this.writeFailure = error
        console.warn('[bots] could not save look-around record', error)
      })
  }

  private writeFailure: unknown = null
}

function runSessionsOf(state: BotLookState): Set<string> {
  return new Set([
    ...backgroundRunSessionIds(state),
    ...(state.tidyUp ? backgroundRunSessionIds(state.tidyUp) : []),
    ...(state.closeReviews ?? []).map((review) => review.sessionId)
  ])
}

/** The sessions in one state's looks and tidy-ups but not the other's. */
function changedRunSessions(before: BotLookState, after: BotLookState): Set<string> {
  const was = runSessionsOf(before)
  const is = runSessionsOf(after)
  return new Set([...was, ...is].filter((id) => !was.has(id) || !is.has(id)))
}
