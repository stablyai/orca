import type {
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  claudeBackgroundLaunchOutputPath,
  isBackgroundTaskOutputId,
  isBackgroundTaskOutputPath
} from '#shared/agent-session/background-tasks/background-task-output-file'
import {
  isBackgroundTaskBlock,
  type NativeChatBackgroundTaskBlock
} from '#shared/native-chat/native-chat-types'
import { claudeBackgroundTaskIdentity } from '../../../../../claude/background-tasks/claude-background-task-identity'

const PAGE_LIMIT = 50
const MAX_PAGES = 20
/** How far past its row a task's launch is looked for: the call sits just before it. */
const LAUNCH_PAGES = 2
const KNOWN_LIMIT = 256
/** A scan that found nothing is not repeated by every poll of a running task. */
const MISS_MS = 5_000
/** Only a shell's own reply names a launch; other tools can quote one. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

type JournalSource = {
  history: (request: AgentSessionHistoryRequest) => Promise<AgentSessionHistoryResult>
  historyItem: (sessionId: string, itemId: string) => Promise<AgentJournalRenderItem | null>
}

/** Paths already found, or when the last scan missed, by session, task and launch. */
const known = new Map<string, string | number>()

function remember(key: string, found: string | number): void {
  known.delete(key)
  if (known.size >= KNOWN_LIMIT) {
    known.delete(known.keys().next().value!)
  }
  known.set(key, found)
}

/** A background task's log path, from this session's own journal only: the task row's, once the
 *  task finished, else the reply that launched it. Null when the session names none. */
export async function backgroundTaskOutputPath(
  source: JournalSource,
  sessionId: string,
  taskId: string
): Promise<string | null> {
  if (!isBackgroundTaskOutputId(taskId)) {
    return null
  }
  const row = await newestRow(source.historyItem, sessionId, taskId)
  const key = `${sessionId}\0${taskId}\0${row?.parentToolUseId ?? ''}`
  const found = known.get(key)
  if (typeof found === 'string') {
    return found
  }
  let path = finishedPath(row, taskId)
  if (path === null) {
    if (found !== undefined && Date.now() - found < MISS_MS) {
      return null
    }
    path = await scanForPath(source.history, sessionId, taskId, row)
  }
  remember(key, path ?? Date.now())
  return path
}

/** A restarted Claude can reuse a task id; each run has its own row, numbered from 1. */
async function newestRow(
  historyItem: JournalSource['historyItem'],
  sessionId: string,
  taskId: string
): Promise<NativeChatBackgroundTaskBlock | null> {
  let newest: NativeChatBackgroundTaskBlock | null = null
  for (let run = 1; ; run++) {
    const rowKey = agentJournalItemKey(claudeBackgroundTaskIdentity(taskId, run))
    const row = taskBlock(await historyItem(sessionId, rowKey), taskId)
    if (row === null) {
      return newest
    }
    newest = row
  }
}

function taskBlock(
  item: Pick<AgentJournalRenderItem, 'body'> | null,
  taskId: string
): NativeChatBackgroundTaskBlock | null {
  return item?.body.kind === 'message'
    ? (item.body.blocks.filter(isBackgroundTaskBlock).find((block) => block.taskId === taskId) ??
        null)
    : null
}

function finishedPath(task: NativeChatBackgroundTaskBlock | null, taskId: string): string | null {
  return task?.outputFile && isBackgroundTaskOutputPath(task.outputFile, taskId)
    ? task.outputFile
    : null
}

async function scanForPath(
  history: JournalSource['history'],
  sessionId: string,
  taskId: string,
  row: NativeChatBackgroundTaskBlock | null
): Promise<string | null> {
  let task = row
  let passedTask = false
  let pagesPastTask = 0
  let cursor: AgentJournalCursor | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await history({
      sessionId,
      direction: cursor ? 'before' : 'tail',
      ...(cursor ? { cursor } : {}),
      limit: PAGE_LIMIT
    })
    if (!result.ok) {
      return null
    }
    const launches = new Map<string | undefined, string>()
    // Newest first, so the first row found is the task's latest.
    for (const item of result.page.items.toReversed()) {
      const { body } = item
      if (body.kind === 'tool-call' && body.output && SHELL_TOOLS.has(body.name)) {
        const path = claudeBackgroundLaunchOutputPath(body.output.head, taskId)
        if (path !== null) {
          launches.set(body.callId, path)
        }
      }
      const block = taskBlock(item, taskId)
      task ??= block
      passedTask ||= block !== null
    }
    // A row names the call that launched it, so another call that prints a path is never taken. A
    // command moved to the background after it started has no row; its oldest mention launched it.
    const path =
      finishedPath(task, taskId) ??
      (task?.parentToolUseId === undefined
        ? [...launches.values()].at(-1)
        : launches.get(task.parentToolUseId))
    if (path !== undefined) {
      return path
    }
    if (
      (passedTask && ++pagesPastTask > LAUNCH_PAGES) ||
      !result.page.hasOlder ||
      !result.page.window.oldest
    ) {
      return null
    }
    cursor = result.page.window.oldest
  }
  return null
}
