import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { ModelUsage, UsageUnknown } from '../../contracts'
import { turnCostUsd, type TurnUsage } from './claude-pricing'
import { findTranscript } from './claude-transcript'

const count = z.int().nonnegative()
const optionalCount = count.nullish().transform((value) => value ?? 0)
const usageLine = z.object({
  type: z.literal('assistant'),
  requestId: z.string().nullish(),
  timestamp: z.iso.datetime().nullish().catch(null),
  message: z.object({
    id: z.string().nullish(),
    // Stored as it stands, so anything that does not look like an id is refused.
    model: z.string().regex(/^[\w.:/@[\]-]{1,100}$/),
    usage: z.object({
      input_tokens: count,
      output_tokens: count,
      cache_read_input_tokens: optionalCount,
      cache_creation_input_tokens: optionalCount,
      cache_creation: z.object({ ephemeral_1h_input_tokens: optionalCount }).nullish(),
      speed: z.string().nullish()
    })
  })
})
const claimsUsage = z.object({
  type: z.literal('assistant'),
  message: z.object({ usage: z.object({}) })
})
const syntheticLine = z.object({ message: z.object({ model: z.literal('<synthetic>') }) })

/** `fast` responses are billed at a premium the price table does not hold. */
type Turn = { model: string; usage: TurnUsage; fast: boolean }

type SessionTurns = {
  turns: Map<string, Turn>
  /** Some usage could not be read, so the totals are only the known part. */
  incomplete: boolean
  startedAt: string | null
  endedAt: string | null
}

type ClaudeUsage = Pick<SessionTurns, 'startedAt' | 'endedAt'> & { models: ModelUsage[] }

const roundUsd = (usd: number) => Math.round(usd * 1_000_000) / 1_000_000

export const unknownUsage = (unknown: UsageUnknown): ModelUsage => ({
  model: null,
  tokens: null,
  costUsd: null,
  unknown
})

const newSession = (): SessionTurns => ({
  turns: new Map(),
  incomplete: false,
  startedAt: null,
  endedAt: null
})

/** Adds each API response once, however many lines or files repeat it. */
function addTurns(session: SessionTurns, text: string): void {
  for (const raw of text.split('\n')) {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      // A line torn by a crash may have held a response.
      session.incomplete ||= raw.includes('"usage"')
      continue
    }
    const parsed = usageLine.safeParse(json)
    if (!parsed.success) {
      session.incomplete ||=
        claimsUsage.safeParse(json).success && !syntheticLine.safeParse(json).success
      continue
    }
    const { message, requestId, timestamp } = parsed.data
    const { usage, model } = message
    const written = usage.cache_creation_input_tokens
    const cacheWrite1h = Math.min(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, written)
    const key = message.id ? `${message.id}:${requestId ?? ''}` : `line:${session.turns.size}`
    const seen = session.turns.get(key)
    const most = (field: keyof TurnUsage, value: number) => Math.max(seen?.usage[field] ?? 0, value)
    // Every content block repeats its response's usage, and early copies hold partial counts.
    session.turns.set(key, {
      model: seen?.model ?? model,
      fast: seen?.fast || usage.speed === 'fast',
      usage: {
        input: most('input', usage.input_tokens),
        output: most('output', usage.output_tokens),
        cacheRead: most('cacheRead', usage.cache_read_input_tokens),
        cacheWrite5m: most('cacheWrite5m', written - cacheWrite1h),
        cacheWrite1h: most('cacheWrite1h', cacheWrite1h)
      }
    })
    if (timestamp) {
      const at = new Date(timestamp).toISOString()
      session.startedAt = session.startedAt && session.startedAt < at ? session.startedAt : at
      session.endedAt = session.endedAt && session.endedAt > at ? session.endedAt : at
    }
  }
}

function summarize({ turns, incomplete, startedAt, endedAt }: SessionTurns): ClaudeUsage {
  const byModel = new Map<string, ModelUsage & { tokens: NonNullable<ModelUsage['tokens']> }>()
  for (const { model, usage, fast } of turns.values()) {
    const cost = fast ? null : turnCostUsd(model, usage)
    const total = byModel.get(model) ?? {
      model,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      costUsd: 0,
      unknown: null
    }
    total.tokens.input += usage.input
    total.tokens.output += usage.output
    total.tokens.cacheRead += usage.cacheRead
    total.tokens.cacheWrite += usage.cacheWrite5m + usage.cacheWrite1h
    if (cost === null || total.costUsd === null) {
      total.costUsd = null
      total.unknown = 'no-price'
    } else {
      total.costUsd += cost
    }
    byModel.set(model, total)
  }
  const models: ModelUsage[] = [...byModel.values()].map((total) => ({
    ...total,
    costUsd: total.costUsd === null ? null : roundUsd(total.costUsd)
  }))
  if (incomplete) {
    models.push(unknownUsage('unreadable'))
  } else if (models.length === 0) {
    models.push(unknownUsage('no-usage'))
  }
  return { models, startedAt, endedAt }
}

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT'

/** Usage of one Claude session with its subagents, whose files sit in a folder named after it. */
export async function readClaudeUsage(
  sessionId: string,
  cwd: string,
  reportedPath?: string
): Promise<ClaudeUsage> {
  const none = (unknown: UsageUnknown) => ({
    models: [unknownUsage(unknown)],
    startedAt: null,
    endedAt: null
  })
  // The reported path covers other profile folders, but only this session's own file counts.
  const reported = reportedPath && basename(reportedPath) === `${sessionId}.jsonl`
  let text = reported
    ? await readFile(reportedPath, 'utf8').catch((error: unknown) => (isMissing(error) ? '' : null))
    : ''
  let transcript = reported ? reportedPath : null
  if (text === '') {
    transcript = await findTranscript(sessionId, cwd)
    text = transcript && (await readFile(transcript, 'utf8').catch(() => null))
    if (!transcript) {
      return none('no-transcript')
    }
  }
  if (text === null || !transcript) {
    return none('unreadable')
  }
  const session = newSession()
  addTurns(session, text)
  const folder = join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  const names = await readdir(folder, { recursive: true }).catch((error: unknown) => {
    session.incomplete ||= !isMissing(error)
    return []
  })
  for (const name of names.filter((entry) => entry.endsWith('.jsonl'))) {
    const subagent = await readFile(join(folder, name), 'utf8').catch(() => null)
    if (subagent === null) {
      session.incomplete = true
    } else {
      addTurns(session, subagent)
    }
  }
  return summarize(session)
}
