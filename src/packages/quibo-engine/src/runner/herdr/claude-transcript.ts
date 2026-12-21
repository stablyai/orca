import { access, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { turnCostUsd } from './claude-pricing'

const count = z.number().nonnegative().catch(0)
const line = z.object({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  requestId: z.string().optional(),
  message: z
    .object({
      id: z.string().optional(),
      model: z.string().optional(),
      content: z.unknown(),
      usage: z
        .object({
          input_tokens: count,
          output_tokens: count,
          cache_read_input_tokens: count,
          cache_creation_input_tokens: count,
          cache_creation: z
            .object({ ephemeral_5m_input_tokens: count, ephemeral_1h_input_tokens: count })
            .optional()
        })
        .optional()
    })
    .optional()
})

type PendingTool = { toolName: string; toolInput: string }

/** `pending` is a tool call still without a result: what a blocked agent is waiting on. */
export type RunReport = { summary: string; cost: number; pending?: PendingTool }

const roundUsd = (usd: number) => Math.round(usd * 1_000_000) / 1_000_000

const questionCall = z.object({
  type: z.literal('tool_use'),
  name: z.literal('AskUserQuestion'),
  input: z.object({
    questions: z.array(
      z.object({
        question: z.string(),
        options: z.array(z.object({ label: z.string() })).catch([])
      })
    )
  })
})

/** A question asked through the tool is what the agent said, though it is not a text block. */
function questionOf(block: unknown): string[] {
  const call = questionCall.safeParse(block)
  return call.success
    ? call.data.input.questions.map(({ question, options }) =>
        [question, ...options.map(({ label }) => `- ${label}`)].join('\n')
      )
    : []
}

const toolUse = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()).catch({})
})
const toolResult = z.object({ type: z.literal('tool_result'), tool_use_id: z.string() })

const INPUT_KEYS = ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern']
// A subagent runs while its call is pending; the call itself is not what needs an answer.
const SUBAGENT_TOOLS = new Set(['Agent', 'Task'])

function trackPending(pending: Map<string, PendingTool>, content: unknown): void {
  for (const block of Array.isArray(content) ? content : []) {
    const result = toolResult.safeParse(block)
    if (result.success) {
      pending.delete(result.data.tool_use_id)
      continue
    }
    const call = toolUse.safeParse(block)
    if (!call.success || SUBAGENT_TOOLS.has(call.data.name)) {
      continue
    }
    const { id, name, input } = call.data
    const detail = INPUT_KEYS.map((key) => input[key]).find((value) => typeof value === 'string')
    pending.set(id, {
      toolName: name,
      toolInput: questionOf(block).join('\n') || String(detail ?? '')
    })
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .flatMap((block) =>
      block && block.type === 'text' && typeof block.text === 'string'
        ? [block.text]
        : questionOf(block)
    )
    .join('\n')
}

/** Summary is the last thing the agent said; cost counts each API response once. */
export function parseClaudeTranscript(text: string): RunReport {
  const costs = new Map<string, number>()
  const pending = new Map<string, PendingTool>()
  let summary = ''
  for (const raw of text.split('\n')) {
    let parsed
    try {
      parsed = line.safeParse(JSON.parse(raw))
    } catch {
      continue
    }
    if (!parsed.success || !parsed.data.message) {
      continue
    }
    const { type, message, requestId, isSidechain } = parsed.data
    if (!isSidechain) {
      trackPending(pending, message.content)
    }
    if (type !== 'assistant') {
      continue
    }
    const said = textOf(message.content).trim()
    if (said && !isSidechain) {
      summary = said
    }
    const usage = message.usage
    if (!usage || !message.model) {
      continue
    }
    const split = usage.cache_creation
    const cacheWrite1h = Math.min(
      split?.ephemeral_1h_input_tokens ?? 0,
      usage.cache_creation_input_tokens
    )
    // Each content block repeats its response's usage; the last copy holds the final counts.
    costs.set(
      message.id ? `${message.id}:${requestId ?? ''}` : `line:${costs.size}`,
      turnCostUsd(message.model, {
        input: usage.input_tokens,
        output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens,
        cacheWrite5m: usage.cache_creation_input_tokens - cacheWrite1h,
        cacheWrite1h
      })
    )
  }
  const cost = [...costs.values()].reduce((sum, value) => sum + value, 0)
  const [waitingOn] = pending.values()
  return { summary, cost: roundUsd(cost), ...(waitingOn ? { pending: waitingOn } : {}) }
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/

async function findTranscript(sessionId: string, cwd: string): Promise<string | null> {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
  const file = `${sessionId}.jsonl`
  const exists = (path: string) =>
    access(path).then(
      () => true,
      () => false
    )
  const direct = join(projects, cwd.replace(/[^A-Za-z0-9]/g, '-'), file)
  if (await exists(direct)) {
    return direct
  }
  // Claude's folder naming has changed across versions, so look in every project.
  const entries = await readdir(projects, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(projects, entry.name, file)
    if (entry.isDirectory() && (await exists(path))) {
      return path
    }
  }
  return null
}

/** Subagents write their own transcripts in a folder named after the session. */
async function subagentCost(transcript: string): Promise<number> {
  const folder = join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  const names = await readdir(folder).catch(() => [])
  let cost = 0
  for (const name of names.filter((entry) => entry.endsWith('.jsonl'))) {
    const text = await readFile(join(folder, name), 'utf8').catch(() => '')
    cost += parseClaudeTranscript(text).cost
  }
  return cost
}

/** An empty report when the session's transcript is not on this machine. */
export async function readClaudeReport(sessionId: string, cwd: string): Promise<RunReport> {
  const transcript = SESSION_ID.test(sessionId) ? await findTranscript(sessionId, cwd) : null
  const text = transcript && (await readFile(transcript, 'utf8').catch(() => null))
  if (!transcript || text === null) {
    return { summary: '', cost: 0 }
  }
  const report = parseClaudeTranscript(text)
  return { ...report, cost: roundUsd(report.cost + (await subagentCost(transcript))) }
}
