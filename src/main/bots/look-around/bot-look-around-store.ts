// Each bot's look-around record on its host: runs, suggestions and the owner's Start and Dismiss.
// One file beside the profile, separate from the bot record, so a suggestion never rewrites a bot.
import { BotTidyUpSummarySchema } from '../../../shared/bots/soul-memory/bot-tidy-up'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { SUGGESTION_SOURCES } from '../../../shared/bots/look-around/bot-look-around'
import { backgroundRunSessionIds, EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'
import type { BackgroundRuns } from '../automations/bot-background-run-history'
import {
  lookFailureIsQuiet,
  nightlyRunFailureIsQuiet,
  usageLimitNotedBefore
} from './bot-look-around-failures'
import { backgroundRunSlept } from '../automations/bot-background-run'
import {
  backgroundRunMembershipChanged,
  updateBackgroundRunOwners
} from '../bot-background-run-membership'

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
    homeSummary: z
      .object({ runs: z.array(RunSchema), pastSessionIds: z.array(z.string()).optional() })
      .optional(),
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
      .optional()
  })
)

const FileSchema = lazyZodSchema(() => z.object({ bots: z.record(z.string(), BotLookSchema) }))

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
      const file = path()
      await writeFileDurable(durableWriteTempPath(file), file, text, 0o600)
    }
  }
}

export class BotLookAroundStore {
  private bots: Map<string, BotLookState> | null = null
  /** Session authority survives history trimming; metadata changes leave the index intact. */
  private runOwners: {
    look: Map<string, string>
    tidyUp: Map<string, string>
    summary: Map<string, string>
  } | null = null
  private writing: Promise<void> = Promise.resolve()
  private writeFailure: unknown
  private saveQueued = false
  private serializedBots: Map<string, string> | null = null
  private readonly dirtyBots = new Set<string>()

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

  /** Tool-free background runs, including summaries, keep their role after restart. */
  botOfReplyOnly(sessionId: string): string | null {
    return this.owners().tidyUp.get(sessionId) ?? this.owners().summary.get(sessionId) ?? null
  }

  botOfHomeSummary(sessionId: string): string | null {
    return this.owners().summary.get(sessionId) ?? null
  }

  private owners(): {
    look: Map<string, string>
    tidyUp: Map<string, string>
    summary: Map<string, string>
  } {
    if (!this.runOwners) {
      const look = new Map<string, string>()
      const tidyUp = new Map<string, string>()
      const summary = new Map<string, string>()
      for (const [botId, state] of this.all()) {
        backgroundRunSessionIds(state).forEach((id) => look.set(id, botId))
        if (state.homeSummary) {
          backgroundRunSessionIds(state.homeSummary).forEach((id) => summary.set(id, botId))
        }
        if (state.tidyUp) {
          backgroundRunSessionIds(state.tidyUp).forEach((id) => tidyUp.set(id, botId))
        }
      }
      this.runOwners = { look, tidyUp, summary }
    }
    return this.runOwners
  }

  /** A look's or a tidy-up's turn is no news when it succeeds, whatever it ended with (its owner
   *  hears through Up next or memory History), when the host slept during it (it is missed and
   *  tried again), when a look fails under `lookFailureIsQuiet` or its usage limit follows
   *  another's, and when a tidy-up fails under `nightlyRunFailureIsQuiet`; any other session's turn
   *  is news. */
  lookTurnIsQuiet(
    sessionId: string,
    outcome: 'success' | 'failure',
    usageLimited = false
  ): boolean {
    const look = this.botOfLook(sessionId)
    const tidy = look === null ? (this.owners().tidyUp.get(sessionId) ?? null) : null
    const summary = this.botOfReplyOnly(sessionId)
    const runs =
      look !== null
        ? this.get(look)
        : tidy !== null
          ? this.get(tidy).tidyUp
          : summary !== null
            ? this.get(summary).homeSummary
            : undefined
    return (
      runs !== undefined &&
      (outcome === 'success' ||
        backgroundRunSlept(sessionId) ||
        (look !== null
          ? lookFailureIsQuiet(runs, sessionId) ||
            (usageLimited && usageLimitNotedBefore(runs.runs, sessionId))
          : nightlyRunFailureIsQuiet(runs, sessionId, usageLimited)))
    )
  }

  /** Applies a change, saves it, and tells clients; unchanged state writes nothing. */
  update<T>(botId: string, change: (state: BotLookState) => { state: BotLookState; result: T }): T {
    const before = this.get(botId)
    const { state, result } = change(before)
    if (state !== before) {
      this.all().set(botId, state)
      if (this.runOwners) {
        updateBackgroundRunOwners(this.runOwners.look, botId, before, state)
        updateBackgroundRunOwners(this.runOwners.tidyUp, botId, before.tidyUp, state.tidyUp)
        updateBackgroundRunOwners(
          this.runOwners.summary,
          botId,
          before.homeSummary,
          state.homeSummary
        )
      }
      this.save(botId)
      this.onChange(changedRunSessions(before, state))
    }
    return result
  }

  forget(botId: string): void {
    const previous = this.all().get(botId)
    if (!previous) {
      return
    }
    const retained = (runs: BackgroundRuns | undefined) =>
      runs ? { runs: [], pastSessionIds: backgroundRunSessionIds(runs) } : undefined
    if (runSessionsOf(previous).size === 0) {
      this.all().delete(botId)
    } else {
      this.all().set(botId, {
        runs: [],
        pastSessionIds: backgroundRunSessionIds(previous),
        suggestions: [],
        dismissals: [],
        tidyUp: retained(previous.tidyUp),
        homeSummary: retained(previous.homeSummary)
      })
    }
    this.save(botId)
  }

  /** Resolves once every change so far is on disk. */
  flushed(): Promise<void> {
    return this.writing
  }

  async requireFlushed(): Promise<void> {
    await this.writing
    if (this.writeFailure !== undefined) {
      throw this.writeFailure
    }
  }

  private serialize(): string {
    if (!this.serializedBots) {
      this.serializedBots = new Map(
        Array.from(this.all(), ([id, state]) => [id, JSON.stringify(state)])
      )
    } else {
      for (const id of this.dirtyBots) {
        const state = this.all().get(id)
        if (state) {
          this.serializedBots.set(id, JSON.stringify(state))
        } else {
          this.serializedBots.delete(id)
        }
      }
    }
    this.dirtyBots.clear()
    return `{"bots":{${Array.from(this.serializedBots, ([id, json]) => `${JSON.stringify(id)}:${json}`).join(',')}}}`
  }

  private save(botId: string): void {
    this.dirtyBots.add(botId)
    // A write already queued but not started serialises the latest state, so it covers this change.
    if (this.saveQueued) {
      return
    }
    this.saveQueued = true
    this.writing = this.writing
      .then(async () => {
        this.saveQueued = false
        await this.io.write(this.serialize())
        this.writeFailure = undefined
      })
      .catch((error: unknown) => {
        this.writeFailure = error
        console.warn('[bots] could not save look-around record', error)
      })
  }
}

function runSessionsOf(state: BotLookState): Set<string> {
  return new Set([
    ...backgroundRunSessionIds(state),
    ...(state.tidyUp ? backgroundRunSessionIds(state.tidyUp) : []),
    ...(state.homeSummary ? backgroundRunSessionIds(state.homeSummary) : [])
  ])
}

/** The sessions in one state's looks and tidy-ups but not the other's. */
function changedRunSessions(before: BotLookState, after: BotLookState): Set<string> {
  if (
    !backgroundRunMembershipChanged(before, after) &&
    !backgroundRunMembershipChanged(before.tidyUp, after.tidyUp) &&
    !backgroundRunMembershipChanged(before.homeSummary, after.homeSummary)
  ) {
    return new Set()
  }
  const was = runSessionsOf(before)
  const is = runSessionsOf(after)
  return new Set([...was, ...is].filter((id) => !was.has(id) || !is.has(id)))
}
