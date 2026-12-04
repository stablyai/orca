import { BoundedMap } from '../../../shared/collections/bounded-map'
import { ClaudeEvictedTaskRunFilter } from './claude-evicted-task-run-filter'
import { record, taskAliasId, taskId } from './claude-background-task-frames'
import { isClaudeForkedCommandTask } from '../subagents/claude-subagent-task-frames'
import type { ClaudeBackgroundTaskDescriptor } from './claude-background-task-identity'

const MAX_RETIRED_TASKS = 512
const MAX_ALIASES_PER_TASK = 32

export type ClaudeTaskInvocation = {
  toolUseId?: string
  parentTaskId?: string
  /** Only current provider evidence may correct durable producer attribution. */
  reportedParentTaskId?: string
  excluded: boolean
  /** Its later frames repeat the ambient flags without saying what started it. */
  forkedCommand?: boolean
  monitor: boolean
  ended?: { status: string; toolUseId?: string }
  /** Only accepted current evidence proves an alias is historical after replacement. */
  observed: boolean
}

type Selection = { invocation: ClaudeTaskInvocation; current: boolean; acceptsStart: boolean }
type Task = { current: ClaudeTaskInvocation; aliases: Map<string, ClaudeTaskInvocation> }

/** Acquisition-local provider facts; saved ownership never establishes a live task. */
export class ClaudeTaskInvocations {
  private readonly active = new Map<string, Task>()
  private readonly retired = new BoundedMap<string, Task>({
    maxEntries: MAX_RETIRED_TASKS,
    onEvict: (task, id) => this.recordEvictedTask(id, task)
  })
  private readonly observations = new WeakMap<object, Map<string, Selection>>()
  private readonly evictedHistorical = new ClaudeEvictedTaskRunFilter()

  constructor(
    private readonly saved?: {
      background: (id: string, run?: string) => ClaudeBackgroundTaskDescriptor | undefined
      parent: (id: string, run?: string) => string | undefined
      canonical?: (run: string) => string | null
      hasRun?: (id: string, run: string) => boolean
      isSubagent?: (id: string) => boolean
      isBackgroundSubagent?: (id: string) => boolean
      launchOf?: (id: string) => string | undefined
    },
    /** Claude announces a top-level Monitor as a shell task before its tool result names the task. */
    private readonly isMonitorCall?: (toolUseId: string) => boolean
  ) {}

  observe(message: Record<string, unknown>): void {
    if (message.type !== 'system' || this.observations.has(message)) {
      return
    }
    const selections = new Map<string, Selection>()
    this.observations.set(message, selections)
    const roster = message.subtype === 'background_tasks_changed'
    const entries = roster && Array.isArray(message.tasks) ? message.tasks : [message]
    for (const entry of entries) {
      const frame = record(entry)
      const id = frame && taskId(frame)
      if (!frame || !id) {
        continue
      }
      const run = taskAliasId(frame.tool_use_id) ?? taskAliasId(record(frame.patch)?.tool_use_id)
      const start = message.subtype === 'task_started'
      const selection = this.select(id, run, start)
      const { invocation, acceptsStart } = selection
      if ((!start && !roster) || acceptsStart) {
        invocation.observed ||= selection.current
        invocation.toolUseId ??= run
        invocation.reportedParentTaskId =
          taskAliasId(frame.parent_task_id) ?? invocation.reportedParentTaskId
        invocation.parentTaskId = invocation.reportedParentTaskId ?? invocation.parentTaskId
        invocation.forkedCommand ||= isClaudeForkedCommandTask(frame)
        invocation.excluded ||=
          !invocation.forkedCommand && (frame.ambient === true || frame.skip_transcript === true)
        invocation.monitor ||= run !== undefined && this.isMonitorCall?.(run) === true
        if (start && acceptsStart) {
          invocation.ended = undefined
        }
      }
      if (message.subtype === 'task_notification') {
        invocation.ended = { status: String(frame.status), toolUseId: invocation.toolUseId }
      }
      const task = this.lookupTask(id)
      if (task) {
        if (invocation.toolUseId && (selection.current || !start)) {
          this.rememberAlias(id, task, invocation.toolUseId, invocation)
        }
        this.syncRetention(id, task)
      }
      selections.set(id, selection)
      if (roster) {
        this.observations.set(frame, new Map([[id, selection]]))
      }
    }
  }

  selection(message: Record<string, unknown>, id: string): Selection | undefined {
    this.observe(message)
    return this.observations.get(message)?.get(id)
  }

  get(id: string, run?: string): ClaudeTaskInvocation | undefined {
    const task = this.lookupTask(id)
    return task && this.resolveInvocation(task, run)
  }

  parentOf = (id: string, run?: string): string | undefined => {
    const task = this.lookupTask(id)
    const invocation = task && (run === undefined ? task.current : this.readAlias(task, run))
    return invocation
      ? invocation.parentTaskId
      : (this.saved?.background(id, run)?.linkage.parentAgentId ?? this.saved?.parent(id, run))
  }

  /** The journal has a background-task row for it, or a subagent row saved as told to outlive
   *  its turn. Foreground commands and subagents have neither. */
  savedAsBackground(id: string): boolean {
    return (
      this.saved?.background(id) !== undefined || this.saved?.isBackgroundSubagent?.(id) === true
    )
  }

  savedAsSubagent(id: string): boolean {
    return this.saved?.isSubagent?.(id) === true
  }

  /** The saved tool call that launched a subagent, which its start carried. */
  savedLaunch(id: string): string | undefined {
    return this.saved?.launchOf?.(id)
  }

  excludeMonitor(id: string, run?: string): void {
    this.select(id, taskAliasId(run), true).invocation.monitor = true
    const task = this.lookupTask(id)
    if (task) {
      this.syncRetention(id, task)
    }
  }

  settle(id: string, status: unknown, run?: string): void {
    const task = this.lookupTask(id)
    const invocation = task && this.resolveInvocation(task, run)
    if (task && invocation) {
      invocation.ended = { status: String(status), toolUseId: invocation.toolUseId }
      this.syncRetention(id, task)
    }
  }

  settleFrame(id: string, message: Record<string, unknown>): void {
    this.settle(
      id,
      record(message.patch)?.status ?? message.status,
      taskAliasId(message.tool_use_id) ?? taskAliasId(record(message.patch)?.tool_use_id)
    )
  }

  clear(): void {
    this.active.clear()
    this.retired.clear()
    this.evictedHistorical.clear()
  }

  private lookupTask(id: string): Task | undefined {
    return this.active.get(id) ?? this.retired.get(id)
  }

  private isRetirable(task: Task): boolean {
    return task.current.ended !== undefined || task.current.excluded
  }

  private syncRetention(id: string, task: Task): void {
    if (this.isRetirable(task)) {
      this.active.delete(id)
      this.retired.set(id, task)
    } else {
      this.retired.delete(id)
      this.active.set(id, task)
    }
  }

  private resolveInvocation(task: Task, run?: string): ClaudeTaskInvocation | undefined {
    return run === undefined
      ? task.current
      : (this.readAlias(task, run) ??
          (task.current.toolUseId === undefined ? task.current : undefined))
  }

  private readAlias(task: Task, run: string): ClaudeTaskInvocation | undefined {
    const invocation = task.aliases.get(run)
    if (!invocation) {
      return undefined
    }
    task.aliases.delete(run)
    task.aliases.set(run, invocation)
    return invocation
  }

  private rememberAlias(
    id: string,
    task: Task,
    run: string,
    invocation: ClaudeTaskInvocation
  ): void {
    task.aliases.delete(run)
    task.aliases.set(run, invocation)
    if (task.aliases.size <= MAX_ALIASES_PER_TASK) {
      return
    }
    for (const alias of task.aliases.keys()) {
      if (task.aliases.size <= MAX_ALIASES_PER_TASK) {
        break
      }
      if (alias === run || alias === task.current.toolUseId) {
        continue
      }
      const evicted = task.aliases.get(alias)
      task.aliases.delete(alias)
      if (evicted?.observed) {
        this.evictedHistorical.record(id, alias)
      }
    }
  }

  private isSavedHistoricalRun(id: string, run: string): boolean {
    return (
      this.saved?.background(id, run)?.toolUseId === run ||
      this.saved?.canonical?.(run) === id ||
      this.saved?.hasRun?.(id, run) === true
    )
  }

  private recordEvictedTask(id: string, task: Task): void {
    const currentRun = task.current.toolUseId
    for (const [alias, invocation] of task.aliases) {
      if (alias !== currentRun && invocation.observed) {
        this.evictedHistorical.record(id, alias)
      }
    }
    if (
      currentRun !== undefined &&
      task.current.observed &&
      task.current.ended !== undefined &&
      task.current.ended.status !== 'completed' &&
      task.current.ended.toolUseId !== undefined
    ) {
      this.evictedHistorical.record(id, currentRun)
    }
  }

  private select(id: string, run: string | undefined, start: boolean): Selection {
    let task = this.lookupTask(id)
    if (!task) {
      if (run !== undefined && this.evictedHistorical.has(id, run)) {
        return {
          invocation: { ...this.recover(id, run), observed: true },
          current: false,
          acceptsStart: false
        }
      }
      const latest = this.saved?.background(id)
      const latestRun = latest ? latest.toolUseId : this.saved?.launchOf?.(id)
      if (
        start &&
        run !== undefined &&
        latestRun !== undefined &&
        run !== latestRun &&
        this.isSavedHistoricalRun(id, run)
      ) {
        return {
          invocation: { ...this.recover(id, run), observed: true },
          current: false,
          acceptsStart: false
        }
      }
      const current = this.recover(id, latest ? undefined : (latestRun ?? run))
      task = { current, aliases: new Map() }
      if (current.toolUseId) {
        this.rememberAlias(id, task, current.toolUseId, current)
      }
      this.active.set(id, task)
    }
    let invocation = task.current
    if (run !== undefined && invocation.toolUseId !== undefined && invocation.toolUseId !== run) {
      const existing = this.readAlias(task, run)
      const isSavedHistorical = this.isSavedHistoricalRun(id, run)
      const isEvictedHistorical = !existing && this.evictedHistorical.has(id, run)
      invocation = existing ?? this.recover(id, run)
      if (isEvictedHistorical) {
        invocation.observed = true
      }
      // A known historical alias cannot replace the current invocation; a pending tool result can.
      if (
        start &&
        !invocation.observed &&
        !isSavedHistorical &&
        (task.current.ended !== undefined || !task.current.observed)
      ) {
        task.current = invocation
      }
      if (!isEvictedHistorical) {
        this.rememberAlias(id, task, run, invocation)
      }
    }
    const current = task.current === invocation
    return {
      invocation,
      current,
      acceptsStart:
        current &&
        (invocation.ended === undefined ||
          (start &&
            (invocation.ended.status === 'completed' || invocation.ended.toolUseId === undefined)))
    }
  }

  private recover(id: string, run?: string): ClaudeTaskInvocation {
    const descriptor = this.saved?.background(id, run)
    return {
      toolUseId: run ?? descriptor?.toolUseId,
      parentTaskId: descriptor?.linkage.parentAgentId ?? this.saved?.parent(id, run),
      observed: false,
      excluded: false,
      monitor: false
    }
  }
}
