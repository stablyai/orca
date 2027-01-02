import { classifyClaudeBackgroundTaskKind } from './claude-background-task-kind'
import { isAgentChildWorkKind } from '../../../../agent-status/child-work/agent-status-child-work-liveness'
import { runsOrcaOrchestrationWait } from '../../../../cli/orca-cli-invocations'
import { redactString } from '../../../../observability/redactor'
import { tokenizeCommandLine } from '../../../../agent-status/process/agent-command-line-entrypoint'
import {
  COMMAND_TOKEN_SCAN_MAX_CHARS,
  getCommandTokenPathBasename
} from '../../../../shell/command-resolution/command-token-scanner'

const CLAUDE_TERMINAL_BACKGROUND_TASK_STATUSES = new Set([
  'idle',
  'done',
  'success',
  'succeeded',
  'complete',
  'completed',
  'finished',
  'failed',
  'error',
  'terminated',
  'exited',
  'aborted',
  'expired',
  'skipped',
  'crashed',
  'killed',
  'cancelled',
  'canceled',
  'timed_out'
])

/** Agent entries from Stop/SubagentStop background_tasks; non-agent tasks do not become rows. */
export type ClaudeBackgroundAgentTask = {
  id: string
  agentType?: string
  description?: string
  running: boolean
  /** Teammate IDs never match lifecycle agent_ids and stay running even after completion, so they prove no per-agent state. */
  teammate: boolean
}

// Claude keeps its artifact live-updates and presence sockets open all session and leaves them out of its own in-flight work, but hook rows drop the ambient flag.
const CLAUDE_AMBIENT_ARTIFACT_MONITOR_PREFIXES = [
  'live updates for artifact ',
  'presence on artifact '
]

function isClaudeAmbientArtifactMonitor(taskType: string, description: unknown): boolean {
  return (
    taskType === 'monitor' &&
    typeof description === 'string' &&
    CLAUDE_AMBIENT_ARTIFACT_MONITOR_PREFIXES.some((prefix) => description.startsWith(prefix))
  )
}

/** One running shell-like entry; `id` and `command` are absent when Claude's row cannot name them. */
export type ClaudeRunningNonAgentTask = {
  interruptible?: true
  id?: string
  /** What it runs (its command, else its description), except worker waits. */
  command?: string
  /** What its command waits for, when that is recognizable. */
  waitReason?: 'ci' | 'timer'
}

/** Match only a direct watch or sleep invocation reported as a running task's command. */
function commandWaitReason(command: unknown): ClaudeRunningNonAgentTask['waitReason'] {
  if (
    typeof command !== 'string' ||
    command.length > COMMAND_TOKEN_SCAN_MAX_CHARS ||
    /[;&|`<>#\r\n]|\$\(/.test(command)
  ) {
    return undefined
  }
  const [binary, ...operands] = tokenizeCommandLine(command)
  const [group, action, ...args] = operands
  const name = binary ? getCommandTokenPathBasename(binary).replace(/\.(?:cmd|exe)$/i, '') : ''
  if (args.includes('--help') || args.includes('-h')) {
    return undefined
  }
  if (
    (name === 'gh' && group === 'run' && action === 'watch') ||
    (name === 'gh' && group === 'pr' && action === 'checks' && args.includes('--watch')) ||
    (name === 'glab' &&
      group === 'ci' &&
      action === 'status' &&
      args.some((arg) => arg === '--live' || arg === '--wait' || arg === '-l' || arg === '-w'))
  ) {
    return 'ci'
  }
  return name === 'sleep' &&
    operands.length > 0 &&
    operands.every((operand) => /^(?:\d+\.?\d*|\.\d+)[smhd]?$/.test(operand))
    ? 'timer'
    : undefined
}

/** Absent/malformed inventory on older Claude builds means retain the tracked roster; never clear it. */
export function readClaudeBackgroundAgentTasks(hookPayload: Record<string, unknown>): {
  present: boolean
  tasks: ClaudeBackgroundAgentTask[]
  truncated: boolean
  /** Ids of the running shell-like entries; one without an id is counted but not listed. */
  runningNonAgentTaskIds: string[]
  /** Running shells blocked on `orca orchestration check --wait`, which recovers them after a listener restart. */
  runningAgentWaitIds: string[]
  /** Every entry that holds the pane; one that cannot be identified is counted without an id. */
  runningNonAgentTasks: ClaudeRunningNonAgentTask[]
} {
  const raw = hookPayload['background_tasks']
  if (!Array.isArray(raw)) {
    return {
      present: false,
      tasks: [],
      truncated: false,
      runningNonAgentTaskIds: [],
      runningAgentWaitIds: [],
      runningNonAgentTasks: []
    }
  }
  const tasks: ClaudeBackgroundAgentTask[] = []
  let truncated = false
  const runningNonAgentTaskIds: string[] = []
  const runningAgentWaitIds: string[] = []
  const runningNonAgentTasks: ClaudeRunningNonAgentTask[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      truncated = true
      runningNonAgentTasks.push({})
      continue
    }
    const obj = item as Record<string, unknown>
    const taskType = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : ''
    const taskStatus = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : ''
    const isTerminal =
      taskStatus.length > 0 && CLAUDE_TERMINAL_BACKGROUND_TASK_STATUSES.has(taskStatus)
    if (taskType.length === 0) {
      truncated = true
      // Qwen Code rows omit `type`; `paused` marks an agent a restart interrupted, and resuming it sends SubagentStart.
      const isQwenAgent = typeof obj.agent_type === 'string' && obj.agent_type.trim().length > 0
      if (!isTerminal && !(isQwenAgent && taskStatus === 'paused')) {
        runningNonAgentTasks.push({})
      } else if (isQwenAgent && typeof obj.id === 'string' && obj.id.trim().length > 0) {
        tasks.push({ id: obj.id.trim(), running: false, teammate: false })
      }
      continue
    }
    if (isClaudeAmbientArtifactMonitor(taskType, obj.description)) {
      continue
    }
    const kind = classifyClaudeBackgroundTaskKind(taskType)
    const isAgentTask = isAgentChildWorkKind(kind)
    // Why: future non-agent types and nonterminal labels must fail active; only typed agent rows or explicit terminal states can safely retire work.
    if (!isAgentTask && !isTerminal) {
      const id = typeof obj.id === 'string' ? obj.id.trim() : ''
      const workerWait = runsOrcaOrchestrationWait(obj.command)
      if (id.length > 0) {
        runningNonAgentTaskIds.push(id)
        if (workerWait) {
          runningAgentWaitIds.push(id)
        }
      }
      const command = [obj.command, obj.description].find(
        (text): text is string => typeof text === 'string' && text.trim().length > 0
      )
      const waitReason = commandWaitReason(obj.command)
      runningNonAgentTasks.push({
        ...((kind === 'command' || kind === 'monitor') &&
          !workerWait && { interruptible: true as const }),
        ...(id.length > 0 ? { id } : {}),
        ...(waitReason ? { waitReason } : {}),
        // Why: these reach worker status, the CLI and the orchestration DB, so credentials never leave here.
        ...(workerWait
          ? {}
          : { command: command ? redactString(command.trim()) : 'background task' })
      })
    }
    if (!isAgentTask) {
      continue
    }
    if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
      truncated = true
      continue
    }
    tasks.push({
      id: obj.id.trim(),
      agentType: typeof obj.agent_type === 'string' ? obj.agent_type : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
      running: !isTerminal,
      teammate: taskType === 'teammate'
    })
  }
  return {
    present: true,
    tasks,
    truncated,
    runningNonAgentTaskIds,
    runningAgentWaitIds,
    runningNonAgentTasks
  }
}
