import { access, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { scrubDeep } from '../../redaction'

const line = z.object({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  message: z.object({ content: z.unknown() }).optional()
})

type PendingTool = { toolName: string; toolInput: string }

/** `pending` is a tool call still without a result: what a blocked agent is waiting on. */
export type RunReport = {
  summary: string
  pending?: PendingTool
  /** A person stopped the agent, and it has said nothing since. */
  interrupted?: true
}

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

const INTERRUPTED = /^\[Request interrupted by user/m

/** Summary is the last thing the agent said. */
export function parseClaudeTranscript(text: string): RunReport {
  const pending = new Map<string, PendingTool>()
  let summary = ''
  let interrupted = false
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
    const { type, message, isSidechain } = parsed.data
    if (!isSidechain) {
      trackPending(pending, message.content)
      interrupted = type === 'user' && INTERRUPTED.test(textOf(message.content))
    }
    if (type !== 'assistant') {
      continue
    }
    const said = textOf(message.content).trim()
    if (said && !isSidechain) {
      summary = said
    }
  }
  const [waitingOn] = pending.values()
  return {
    summary,
    ...(waitingOn ? { pending: waitingOn } : {}),
    ...(interrupted ? { interrupted } : {})
  }
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/

/** Looked up by session id alone, so another session's file is never taken. */
export async function findTranscript(sessionId: string, cwd: string): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) {
    return null
  }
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

/** An empty report when the session's transcript is not on this machine. */
export async function readClaudeReport(sessionId: string, cwd: string): Promise<RunReport> {
  const transcript = await findTranscript(sessionId, cwd)
  const text = transcript && (await readFile(transcript, 'utf8').catch(() => null))
  return text ? scrubDeep(parseClaudeTranscript(text), Infinity) : { summary: '' }
}
