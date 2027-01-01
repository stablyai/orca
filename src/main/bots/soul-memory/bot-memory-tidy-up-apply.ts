// Writes a tidy-up's draft or ops: checked against the MEMORY.md the run read, then written onto the
// files as they are now, memory/ first, so a line MEMORY.md loses is always kept somewhere.
import { dirname, join } from 'node:path'
import { botFailure, botFailureEnglish } from '#shared/bots/core/bot-failure-copy'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryChange,
  type BotMemoryLine,
  botMemoryLineKey,
  countBotMemoryLines
} from '#shared/bot-memory-lines'
import { redactSecretLike } from '#shared/crash-reporting/crash-report-redaction'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { withLimit } from '../automations/bot-background-run'
import type { BotMemoryRecord } from './bot-memory-record'
import { checkTidyUpOps, TIDY_UP_KEEP_SKIP } from './bot-memory-ops'
import type { BotSalvageStore } from './bot-memory-salvage-store'
import { parseTidyUpOps } from './bot-memory-ops-reply'
import { TIDY_UP_FAILURES, type TidyUpApplied } from './bot-memory-tidy-up'
import {
  checkTidyUpDraft,
  tidyUpChangeFor,
  tidyUpDraft,
  tidyUpFileLines,
  tidyUpFileText,
  type TidyUpPlan,
  TidyUpRefused,
  tidyUpSummaryOf
} from './bot-memory-tidy-up-draft'

const looksSecret = ({ line, after }: BotMemoryLine): boolean =>
  redactSecretLike(line) !== line || (after !== null && redactSecretLike(after) !== after)

type ApplyDeps = {
  memory: Pick<BotMemoryRecord, 'change'>
  fs: Pick<
    BotHomeFilesystem,
    'readText' | 'writeText' | 'replaceText' | 'makeDirectory' | 'fileMissing'
  >
  /** Told which lines the status move took, once they are in the journal. */
  salvage?: Pick<BotSalvageStore, 'recordMoved'>
}
type Applied =
  | { error: string; alerted: false }
  | (TidyUpApplied & { opsFailed?: string; moreToAdd?: boolean })
const SALVAGE_RECORD_LIMIT_MS = 10_000
// Models decorate or fence the sentinel; then it must be the whole reply, or a cut-off draft would count.
const TIDY_UP_UNCHANGED_REPLY =
  /^MEMORY\.md unchanged\b|^(?:```[^\n]*\n)?[^\p{L}\p{N}]*MEMORY\.md[`*_]*\s+unchanged[^\p{L}\p{N}]*$/iu

export async function applyTidyUpDraft(
  deps: ApplyDeps,
  run: {
    botId: string
    folder: string
    memory: string
    reply: string
    today: string
    signal?: AbortSignal
  }
): Promise<Applied> {
  const draft = tidyUpDraft(run.reply)
  // The prompt's reply for a night with nothing to change: nothing is written, and a file past the
  // cap still fails, as an unchanged draft would.
  if (!draft && TIDY_UP_UNCHANGED_REPLY.test(run.reply.trim())) {
    return countBotMemoryLines(run.memory) > BOT_MEMORY_INDEX_LINE_CAP
      ? { error: TIDY_UP_FAILURES.tooLong, alerted: false }
      : { learned: [], replaced: [], filed: [], moved: 0, merged: 0 }
  }
  const checked = draft
    ? checkTidyUpDraft(run.memory, draft)
    : { refused: TIDY_UP_FAILURES.noDraft }
  return 'refused' in checked
    ? { error: checked.refused, alerted: false }
    : applyTidyUpPlan(
        deps,
        run,
        await withoutEmptyTopics(deps.fs, join(run.folder, 'memory'), checked.plan)
      )
}

const TOPIC_REFERENCE = /[\s:,;(`]*memory\/([a-z0-9-]+)\.md[)`]*/g

/** Without the topics that get no line, or new pointers only to those that have no file: a fact stated
 *  twice stays in MEMORY.md, each line with its source, so it can leave its new topic empty. */
async function withoutEmptyTopics(
  fs: Pick<BotHomeFilesystem, 'fileMissing'>,
  folder: string,
  plan: TidyUpPlan
): Promise<TidyUpPlan> {
  const topics = new Map(plan.topics)
  const missing = new Set<string>()
  for (const [name, lines] of plan.topics) {
    if (lines.every((line) => line.startsWith('# '))) {
      topics.delete(name)
      if (await fs.fileMissing(join(folder, `${name}.md`))) {
        missing.add(name)
      }
    }
  }
  // A new line may be what a removed one became: then only its reference goes, never its words.
  const corrects =
    plan.replaced.size > 0 ||
    plan.change.removed.some((line) => !plan.filed.has(botMemoryLineKey(line) ?? ''))
  const added = plan.change.added.flatMap((entry) => {
    const named = [...entry.line.matchAll(TOPIC_REFERENCE)].map(([, name]) => name)
    if (named.length === 0 || named.some((name) => !missing.has(name))) {
      return [entry]
    }
    return corrects ? [{ ...entry, line: entry.line.replace(TOPIC_REFERENCE, '') }] : []
  })
  return { ...plan, topics, change: { ...plan.change, added } }
}

/** Ops on `memory` (MEMORY.md as the run's snapshot showed it, after `migration`), applied together
 *  with the migration as one change. An unreadable reply applies only the migration. */
export async function applyTidyUpOps(
  deps: ApplyDeps,
  run: {
    botId: string
    folder: string
    memory: string
    reply: string
    today: string
    migration: TidyUpPlan | null
    exempt?: (text: string) => boolean
    signal?: AbortSignal
  }
): Promise<Applied> {
  const ops = parseTidyUpOps(run.reply)
  const checked = ops ? checkTidyUpOps(run.memory, ops, run.exempt) : null
  const asked = checked?.plan.change
  // No readable reply, or every op skipped: the ops failed, with their first reason, so the run
  // keeps its chats for the next time even when the status move still applies.
  // A skip only because the line reads as the owner's decision is the guard working, not a failure.
  const realSkips = checked?.skipped.filter((why) => !why.endsWith(TIDY_UP_KEEP_SKIP)) ?? []
  const failed = !checked
    ? TIDY_UP_FAILURES.noOps
    : asked?.added.length === 0 && asked.removed.length === 0 && realSkips.length > 0
      ? botFailureEnglish(botFailure('tidyUpAllSkipped', { detail: realSkips[0] }))
      : null
  if (failed && !run.migration) {
    return { error: failed, alerted: false }
  }
  const opsFailed =
    failed && botFailureEnglish(botFailure('tidyUpMovedOnly', { detail: realSkips[0] ?? failed }))
  const plan = joinedPlans(run.migration, failed ? null : (checked?.plan ?? null))
  const applied = await applyTidyUpPlan(deps, run, plan, run.migration)
  return 'error' in applied
    ? applied
    : { ...applied, skipped: checked?.skipped ?? [], ...(opsFailed ? { opsFailed } : {}) }
}

function joinedPlans(first: TidyUpPlan | null, then: TidyUpPlan | null): TidyUpPlan {
  if (!first || !then) {
    return (first ?? then)!
  }
  const topics = new Map(first.topics)
  for (const [name, lines] of then.topics) {
    topics.set(name, [...(topics.get(name) ?? []), ...lines])
  }
  return {
    ...then,
    change: {
      added: [...first.change.added, ...then.change.added],
      removed: [...first.change.removed, ...then.change.removed]
    },
    topics,
    filed: new Set([...first.filed, ...then.filed]),
    replaced: new Set([...first.replaced, ...then.replaced]),
    groups: new Map([...(first.groups ?? []), ...(then.groups ?? [])])
  }
}

async function applyTidyUpPlan(
  deps: ApplyDeps,
  run: { botId: string; folder: string; today: string; signal?: AbortSignal },
  plan: TidyUpPlan,
  migration: TidyUpPlan | null = null
): Promise<Applied> {
  const { botId, folder, today, signal } = run
  const written = new Map<string, number>()
  try {
    signal?.throwIfAborted()
    const made = await deps.memory.change(
      botId,
      folder,
      { kind: 'tidy-up' },
      (file) => tidyUpChangeFor(plan, file),
      async (willMake) => {
        // What the file will really lose, with the anchors History stores from it: a secret-looking
        // one (added since the run read the file) would make the row non-undoable, so refuse.
        if (plan.groups && willMake.removed.some(looksSecret)) {
          throw new TidyUpRefused(TIDY_UP_FAILURES.changed)
        }
        await writeTidyUpFiles(deps.fs, folder, plan, willMake, today, written, signal)
      },
      signal
    )
    if (migration) {
      await recordMoved(deps, run, migration, made)
    }
    const summary = tidyUpSummaryOf(plan, made, written)
    return plan.moreToAdd ? { ...summary, moreToAdd: true } : summary
  } catch (error) {
    if (signal?.aborted) {
      return { error: TIDY_UP_FAILURES.timedOut, alerted: false }
    }
    if (error instanceof TidyUpRefused) {
      return { error: error.message, alerted: false }
    }
    console.warn('[bots] tidy-up could not apply', error)
    return { error: TIDY_UP_FAILURES.notApplied, alerted: false }
  }
}

/** The status move's lines MEMORY.md really lost, which the journal now holds, for salvage. A
 *  record that fails leaves those lines unoffered, never the tidy-up undone. */
async function recordMoved(
  deps: ApplyDeps,
  run: { botId: string; today: string; signal?: AbortSignal },
  migration: TidyUpPlan,
  made: BotMemoryChange
): Promise<void> {
  const moved = new Set(migration.change.removed.map(({ line }) => line.trimEnd()))
  const lines = made.removed.map(({ line }) => line.trimEnd()).filter((line) => moved.has(line))
  if (lines.length === 0 || !deps.salvage || run.signal?.aborted) {
    return
  }
  try {
    const writing = deps.salvage.recordMoved(run.botId, run.today.slice(0, 7), lines, Date.now())
    if ((await withLimit(writing, SALVAGE_RECORD_LIMIT_MS)) === 'timed_out') {
      console.warn('[bots] salvage timed out recording moved lines')
    }
  } catch (error) {
    console.warn('[bots] salvage could not record moved lines', error)
  }
}

/** Each memory/ file with its new lines, guarded like MEMORY.md's own writes: an unreadable or
 *  changing file is never written over, and a retry adds nothing twice. Adds to `written` each
 *  file's lines it really added, headings aside. */
async function writeTidyUpFiles(
  fs: Pick<BotHomeFilesystem, 'readText' | 'writeText' | 'replaceText' | 'makeDirectory'>,
  folder: string,
  plan: TidyUpPlan,
  made: BotMemoryChange,
  today: string,
  written: Map<string, number>,
  signal?: AbortSignal
): Promise<void> {
  const files = tidyUpFileLines(plan, made.removed, today)
  for (const [name, lines] of files) {
    signal?.throwIfAborted()
    const path = join(folder, 'memory', `${name}.md`)
    await fs.makeDirectory(dirname(path))
    signal?.throwIfAborted()
    const before = await fs.readText(path)
    signal?.throwIfAborted()
    const next = tidyUpFileText(name, before, lines)
    if (next === null) {
      continue
    }
    const had = new Set((before ?? '').split(/\r?\n/).map((line) => line.trim()))
    const adding = lines.filter((line) => !line.startsWith('# ') && !had.has(line.trim()))
    const wrote =
      before === null
        ? await fs.writeText(path, next, { exclusive: true })
        : await fs.replaceText(path, before, next)
    if (!wrote) {
      throw new Error(`memory/${name}.md changed or could not be read`)
    }
    written.set(name, (written.get(name) ?? 0) + adding.length)
  }
}
