import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import {
  backgroundTaskBlocks,
  isSettledBackgroundTaskState
} from '../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { readAgentSessionRecordStore } from '../../addressing/session-lineage/structured-session-lineage'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  clearChatWorkerModelWaitStalls,
  type ChatWorkerModelWaitDeps,
  type ChatWorkerModelWaitReportState
} from './chat-worker-model-wait-report'
import {
  classifyCommandWait,
  evaluateCommandDeadline,
  isIntentionalDaemon,
  isPlainRecord,
  openTurnBackgroundCommandBlocksWorker,
  WORKER_COMMAND_RETRY_MS,
  WORKER_COMMAND_WAIT_MS,
  type CommandWaitItem
} from './worker-command-deadline'
import { WORKER_MODEL_WAIT_MS, WORKER_QUIET_TOOL_WAIT_MS } from './worker-model-wait-report'

type ChatOpenTool = Partial<CommandWaitItem> & {
  id: string
  name: string
  waitingFor?: string[]
  startedAt: number
}
export type ChatCommandStretch = {
  key: string
  startedAt: number
  lastWakeAt?: number
  done?: boolean
}
export type ChatOpenCommand = {
  stretch: ChatCommandStretch
  commands: string[]
}
export type ChatWatch = ChatWorkerModelWaitReportState & {
  agent?: string
  turnKey: string
  turnItemId?: string
  activityAt: number
  tools: Map<string, ChatOpenTool>
  bgTasks: Map<string, ChatOpenTool & { command: string }>
  paused: Set<string>
  pausedAt?: number
  attention?: boolean
  seeding?: boolean
  lastRetry?: string
  retried?: boolean
  quietReported?: boolean
  armedKey?: string
  commandStretch?: ChatCommandStretch
  evaluatingDeadline?: boolean
  cancelTimer?: () => void
  unsubscribe: () => void
}
export type ChatOpenTurnAction =
  | { kind: 'command'; key: string; delayMs: number; command: ChatOpenCommand }
  | { kind: 'tool-quiet'; key: string; delayMs: number; toolName: string }
  | { kind: 'model'; key: string; delayMs: number }

export const createChatWatch = (
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  startedAt: number,
  end: () => void
): ChatWatch => ({
  agent:
    deps.readChatAgent?.(sessionId) ??
    readAgentSessionRecordStore()?.getRecord(sessionId)?.provider,
  turnKey: `${sessionId}:${startedAt}`,
  activityAt: startedAt,
  tools: new Map(),
  bgTasks: new Map(),
  paused: new Set(),
  stopSuppressed: false,
  clearStalls: new Set(),
  end,
  unsubscribe: () => {}
})

export function trackChatBgTasks(
  watch: ChatWatch,
  item: AgentJournalRenderItem,
  now: number
): void {
  const blocks = item.body.kind === 'message' ? backgroundTaskBlocks(item.body.blocks) : []
  for (const block of blocks) {
    if (isSettledBackgroundTaskState(block.state)) {
      watch.bgTasks.delete(block.taskId)
      continue
    }
    const startedAt =
      watch.bgTasks.get(block.taskId)?.startedAt ??
      block.startedAt ??
      (watch.seeding ? item.observedAt : now)
    const { taskId: id, label, isDaemon } = block
    watch.bgTasks.set(id, { id, name: label, command: label, isDaemon, startedAt })
  }
}

export function recordRunningChatTool(
  watch: ChatWatch,
  item: AgentJournalRenderItem,
  now: number
): void {
  if (item.body.kind !== 'tool-call' || item.body.state !== 'running') {
    return
  }
  const inputRecord = isPlainRecord(item.body.input) ? item.body.input : null
  const raw = inputRecord?.command ?? inputRecord?.cmd
  const command = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
  const isDaemon = command && inputRecord?.isDaemon === true ? true : undefined
  const startedAt =
    watch.tools.get(item.itemId)?.startedAt ?? (watch.seeding ? item.observedAt : now)
  watch.tools.set(item.itemId, {
    id: item.itemId,
    name: item.body.name,
    command,
    isDaemon,
    waitingFor:
      item.body.name === 'wait_agent' ? codexCollabRowAgentIds(item.body.input) : undefined,
    startedAt
  })
}

function activeOpenCommand(watch: ChatWatch) {
  const commands: (ChatOpenTool & { command: string })[] = []
  let quietTool: string | undefined
  for (const tool of watch.tools.values()) {
    quietTool ??= tool.name
    if (tool.command !== undefined) {
      commands.push({ ...tool, command: tool.command })
    }
  }
  if (openTurnBackgroundCommandBlocksWorker(watch.agent)) {
    commands.push(...watch.bgTasks.values())
  }
  const activeCommands = classifyCommandWait(commands)
  if (!activeCommands) {
    watch.commandStretch = undefined
    return { command: null, quietTool }
  }
  if (!watch.commandStretch) {
    const active = commands.filter((command) => !isIntentionalDaemon(command))
    const startedAt = Math.min(...active.map((command) => command.startedAt))
    watch.commandStretch = { key: `turn:${watch.turnKey}:cmd:${startedAt}`, startedAt }
  }
  return {
    command: { stretch: watch.commandStretch, commands: activeCommands },
    quietTool
  }
}

/** Picks the next due open-turn wait action: 15-min tool-quiet, 55-min repeating command wake, or 10-min model wait. */
export function nextChatOpenTurnAction(watch: ChatWatch, now: number): ChatOpenTurnAction | null {
  if (watch.stopSuppressed) {
    return null
  }
  const { command, quietTool } = activeOpenCommand(watch)
  const stretch = command?.stretch
  const commandAction: ChatOpenTurnAction | null =
    command && stretch && !watch.evaluatingDeadline && !stretch.done
      ? {
          kind: 'command',
          key: stretch.key,
          delayMs: Math.max(
            0,
            WORKER_COMMAND_WAIT_MS - (now - (stretch.lastWakeAt ?? stretch.startedAt))
          ),
          command
        }
      : null
  const quietEligible =
    quietTool !== undefined &&
    !watch.quietReported &&
    !(stretch?.lastWakeAt !== undefined && stretch.lastWakeAt >= watch.activityAt)
  if (quietEligible) {
    const quietDelay = Math.max(0, WORKER_QUIET_TOOL_WAIT_MS - (now - watch.activityAt))
    return commandAction && commandAction.delayMs <= quietDelay
      ? commandAction
      : { kind: 'tool-quiet', key: 'tool-quiet', delayMs: quietDelay, toolName: quietTool }
  }
  if (commandAction || command) {
    return commandAction
  }
  if (watch.quietReported) {
    return null
  }
  return {
    kind: 'model',
    key: 'model',
    delayMs: Math.max(0, WORKER_MODEL_WAIT_MS - (now - watch.activityAt))
  }
}

export function handleChatCommandElapsed(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  watch: ChatWatch,
  command: ChatOpenCommand,
  now: number,
  isCurrent: () => boolean,
  rearm: (delayMs: number) => void
): void {
  const db = deps.getDb()
  const owners = db ? chatWorkerDispatches(sessionId, db) : []
  if (!db || owners.length === 0) {
    watch.end()
    return
  }
  // A worker waiting on its coordinator's answer (`ask` / `check --wait`) is blocked on its lead, not hung.
  const waitingOnLead = owners.some(
    ({ dispatch }) =>
      deps.isWaitingForMail(`dispatch:${dispatch.id}`) || deps.isWaitingForQuestion?.(dispatch.id)
  )
  if (waitingOnLead) {
    rearm(WORKER_COMMAND_RETRY_MS)
    return
  }
  const owner = owners[0]!
  const { stretch } = command
  watch.evaluatingDeadline = true
  clearChatWorkerModelWaitStalls(watch)
  void evaluateCommandDeadline({
    db,
    target: { kind: 'local', dispatch: owner.dispatch },
    from: owner.from,
    waitKey: stretch.key,
    commands: command.commands,
    waitStartedAt: stretch.startedAt,
    lastWakeAt: stretch.lastWakeAt,
    now,
    isStillValid: () => isCurrent() && activeOpenCommand(watch).command?.stretch === stretch,
    deps
  }).then(
    (outcome) => {
      watch.evaluatingDeadline = false
      if (!isCurrent() || watch.commandStretch !== stretch) {
        return
      }
      if (outcome.status === 'done') {
        stretch.done = true
        return
      }
      stretch.lastWakeAt = outcome.lastWakeAt ?? stretch.lastWakeAt
      rearm(outcome.remainingMs)
    },
    (error: unknown) => {
      watch.evaluatingDeadline = false
      console.warn('[orchestration] chat command deadline failed', sessionId, error)
    }
  )
}
