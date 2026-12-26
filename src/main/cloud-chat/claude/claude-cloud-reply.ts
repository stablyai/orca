import type { CloudChatTool } from '../bridge/cloud-chat-turn'
import { jsonField, jsonList, parseCliJson } from '../bridge/cloud-cli-json'
import {
  readClaudeCloudEvents,
  type ClaudeCloudEventsAnswer,
  type ClaudeCloudEventsQuery,
  type ClaudeCloudProgram
} from './claude-cloud-events'
import type { ClaudeCloudPage, ClaudeCloudRow } from './claude-cloud-transcript'

/** A page has one size budget: fewer events cut a long reply less. */
const PAGE_LIMITS = [50, 8, 2] as const

/** Tools with which Claude waits for the person. */
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

const TOOL_KINDS: Record<string, CloudChatTool['kind']> = {
  Bash: 'execute',
  Edit: 'edit',
  Glob: 'search',
  Grep: 'search',
  NotebookEdit: 'edit',
  Read: 'read',
  WebFetch: 'fetch',
  WebSearch: 'search',
  Write: 'edit'
}

type EventsReader = (query: ClaudeCloudEventsQuery) => ReturnType<typeof readClaudeCloudEvents>

export type ClaudeCloudNews =
  | { kind: 'rows'; rows: ClaudeCloudRow[]; readTo: string | null; more: boolean }
  | Extract<ClaudeCloudEventsAnswer, { kind: 'refused' }>

const cutsReply = ({ rows }: ClaudeCloudPage): boolean =>
  rows.some((row) => row.kind === 'claude' && row.cut)

async function readPage(
  read: EventsReader,
  query: Omit<ClaudeCloudEventsQuery, 'limit'>
): ReturnType<EventsReader> {
  let answer = await read({ ...query, limit: PAGE_LIMITS[0] })
  for (const limit of PAGE_LIMITS.slice(1)) {
    if (answer.kind !== 'page' || !cutsReply(answer.page)) {
      break
    }
    answer = await read({ ...query, limit })
  }
  return answer
}

/** What the session said since `readTo`, oldest first; without one, all of it. */
export async function readClaudeCloudNews(
  read: EventsReader,
  sessionId: string,
  readTo: string | null
): Promise<ClaudeCloudNews> {
  const answer = await readPage(read, {
    session_id: sessionId,
    ...(readTo ? { after_id: readTo } : {})
  })
  if (answer.kind !== 'page') {
    return answer
  }
  const { rows, ids, more } = answer.page
  if (readTo) {
    return { kind: 'rows', rows, readTo: ids?.last ?? readTo, more }
  }
  // Only the newest page needs no id, so the first read goes back from there.
  let { page } = answer
  while (page.more && page.ids) {
    const older = await readPage(read, { session_id: sessionId, before_id: page.ids.first })
    if (older.kind !== 'page') {
      return older
    }
    page = older.page
    rows.unshift(...page.rows)
  }
  return { kind: 'rows', rows, readTo: ids?.last ?? null, more: false }
}

export function claudeCloudEventsReader(
  program: ClaudeCloudProgram & { cwd: string },
  signal: AbortSignal
): EventsReader {
  return (query) => readClaudeCloudEvents(program, query, signal)
}

/** Empty when the page cut a long call short. */
function parseInput(text: string): Record<string, unknown> {
  return { ...Object(parseCliJson(text)) }
}

export function claudeCloudTool(row: Extract<ClaudeCloudRow, { kind: 'call' }>): CloudChatTool {
  const input = parseInput(row.text)
  const subject = [input.command, input.file_path, input.pattern, input.url, input.query].find(
    (value) => typeof value === 'string'
  )
  return {
    title: typeof subject === 'string' ? subject : row.tool,
    kind: TOOL_KINDS[row.tool] ?? 'other',
    input
  }
}

/** What Claude waits for, when `row` is a question it left open; null for any other row. */
export function claudeCloudQuestion(row: ClaudeCloudRow): string | null {
  if (row.kind !== 'call' || !QUESTION_TOOLS.has(row.tool)) {
    return null
  }
  const input = parseInput(row.text)
  const { plan } = input
  const asked = jsonList(input, 'questions')
    .map((item) => jsonField(item, 'question'))
    .filter((question) => typeof question === 'string')
  return asked.join('\n') || (typeof plan === 'string' ? plan : '')
}
