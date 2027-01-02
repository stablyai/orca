import { classifyClaudeBackgroundTaskKind } from '#shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-kind'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { record, taskAliasId, taskId } from './claude-background-task-frames'
import {
  isClaudeForkedCommandTask,
  isClaudeSubagentTask
} from '../subagents/claude-subagent-task-frames'
import type { ClaudeBackgroundTaskDescriptor } from './claude-background-task-identity'

export type ClaudeTaskInvocation = {
  toolUseId?: string
  /** A shell can move to the background. Later frames may identify the run without the tool. */
  command?: { taskType: string; runId?: string; backgrounded: boolean }
  parentTaskId?: string
  /** Only current provider evidence may correct durable producer attribution. */
  reportedParentTaskId?: string
  excluded: boolean
  /** Its later frames repeat the ambient flags without saying what started it. */
  forkedCommand?: boolean
  subagent?: boolean
  monitor: boolean
  ended?: { status: string; toolUseId?: string }
  /** Someone stopped it from Orca. */
  stopRequested?: true
  /** A confirmed wake can reopen a run after its launcher was notified. */
  notified?: string | true
  /** Only accepted current evidence proves an alias is historical after replacement. */
  observed: boolean
  /** Synthetic wake and roster evidence cannot establish a new send boundary. */
  started?: boolean
}

type Launch = { toolUseId?: string; runId?: string }

type Selection = {
  invocation: ClaudeTaskInvocation
  current: boolean
  acceptsStart: boolean
  replayed?: true
  earlierEnding?: true
  resumed: boolean
}
type Task = {
  current: ClaudeTaskInvocation
  aliases: Map<string, ClaudeTaskInvocation>
  /** A missed start can only supersede a known resume if the send came later. */
  resumedAt?: number
  startedAt: number
}

function commandLaunch(
  frame: Record<string, unknown>,
  runId?: string
): ClaudeTaskInvocation['command'] {
  const taskType = frame.task_type
  return frame.owned_by_subagent !== true &&
    typeof taskType === 'string' &&
    classifyClaudeBackgroundTaskKind(taskType) === 'command'
    ? { taskType, runId, backgrounded: frame.is_backgrounded !== false }
    : undefined
}

function matchesListedLaunch(
  prior: Launch,
  toolUseId: string,
  command: NonNullable<ClaudeTaskInvocation['command']>
): boolean {
  if (prior.toolUseId && prior.toolUseId !== toolUseId) {
    return false
  }
  if (prior.runId && command.runId) {
    return prior.runId === command.runId
  }
  return prior.toolUseId !== undefined || command.backgrounded
}

/** Acquisition-local provider facts; saved ownership never establishes a live task. */
export class ClaudeTaskInvocations {
  private readonly sends = new Map<string, number>()
  private readonly tasks = new Map<string, Task>()
  private readonly notifications = new BoundedMap<string, string>({ maxEntries: 64 })
  private readonly observations = new WeakMap<object, Map<string, Selection>>()
  /** A list can arrive before the start that identifies the command. */
  private listed = new Map<string, Launch>()
  private readonly unlisted = new WeakMap<object, string[]>()

  constructor(
    private readonly saved?: {
      background: (id: string, run?: string) => ClaudeBackgroundTaskDescriptor | undefined
      parent: (id: string, run?: string) => string | undefined
      isSubagent?: (id: string) => boolean
      isBackgroundSubagent?: (id: string) => boolean
      launchOf?: (id: string) => string | undefined
      canonical?: (toolUseId: string) => string | null
    },
    /** Claude announces a top-level Monitor as a shell task before its tool result names the task. */
    private readonly isMonitorCall?: (toolUseId: string) => boolean
  ) {}

  observe(message: Record<string, unknown>, rosterStart = false): void {
    if (this.observations.has(message)) {
      return
    }
    if (message.type === 'assistant') {
      this.observations.set(message, new Map())
      const envelope = readClaudeMessageEnvelope(message)
      for (const tool of envelope ? claudeToolUses(envelope) : []) {
        if (tool.name === 'SendMessage' && !this.sends.has(tool.id)) {
          this.sends.set(tool.id, this.sends.size + 1)
        }
      }
      return
    }
    if (message.type !== 'system') {
      return
    }
    const selections = new Map<string, Selection>()
    this.observations.set(message, selections)
    const roster = message.subtype === 'background_tasks_changed'
    const entries = roster && Array.isArray(message.tasks) ? message.tasks : [message]
    const listed = roster ? new Map<string, Launch>() : undefined
    for (const entry of entries) {
      const frame = record(entry)
      const id = frame && taskId(frame)
      if (!frame || !id) {
        continue
      }
      const run = taskAliasId(frame.tool_use_id) ?? taskAliasId(record(frame.patch)?.tool_use_id)
      const launch = { toolUseId: run, runId: taskAliasId(frame.run_id) }
      listed?.set(id, launch)
      const start = message.subtype === 'task_started'
      const agentStart = start && isClaudeSubagentTask(frame)
      const mayResume =
        (agentStart || message.subtype === 'task_notification') &&
        frame.ambient !== true &&
        frame.skip_transcript !== true
      const selection = this.select(id, run, start, mayResume)
      const { invocation, acceptsStart } = selection
      // A late update for a reused task ID must not end the new command.
      if (selection.current && this.isStaleCommandUpdate(id, run, launch.runId)) {
        const stale = { ...selection, acceptsStart: false, replayed: true } as const
        selections.set(id, stale)
        if (roster) {
          this.observations.set(frame, new Map([[id, stale]]))
        }
        continue
      }
      const notification =
        message.subtype === 'task_notification' ? taskAliasId(frame.uuid) : undefined
      if (notification) {
        if (notification === invocation.notified || this.notifications.get(notification) === id) {
          selections.set(id, { ...selection, replayed: true })
          continue
        }
        this.notifications.set(notification, id)
      }
      if (acceptsStart) {
        this.observeLaunch(id, invocation, launch, frame, message.subtype, rosterStart)
      }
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
          if (agentStart || frame.task_type != null) {
            invocation.subagent ||= agentStart
          }
          if (agentStart && !rosterStart && invocation.notified === true) {
            invocation.notified = undefined
          }
          invocation.ended = undefined
        }
      }
      if (
        message.subtype === 'task_notification' &&
        (selection.current || !invocation.notified || notification)
      ) {
        if (
          !selection.current &&
          invocation.observed &&
          !invocation.ended &&
          !invocation.excluded
        ) {
          selection.earlierEnding = true
        }
        invocation.notified = notification ?? true
        invocation.started = false
        invocation.ended = { status: String(frame.status), toolUseId: invocation.toolUseId }
      }
      if (invocation.toolUseId) {
        this.tasks.get(id)!.aliases.set(invocation.toolUseId, invocation)
      }
      selections.set(id, selection)
      if (roster) {
        this.observations.set(frame, new Map([[id, selection]]))
      }
    }
    if (listed) {
      this.observeListed(message, listed, selections)
    }
  }

  private observeLaunch(
    id: string,
    invocation: ClaudeTaskInvocation,
    launch: Launch,
    frame: Record<string, unknown>,
    subtype: unknown,
    rosterStart: boolean
  ): void {
    const { toolUseId, runId } = launch
    if (subtype === 'task_started' && !rosterStart && !invocation.started) {
      if (frame.start_listed === true) {
        this.listed.set(id, launch)
      }
      const task = this.tasks.get(id)!
      task.startedAt = this.sends.size
      if (invocation.started === false && task.resumedAt !== undefined) {
        task.resumedAt = this.sends.size
      }
      if (toolUseId) {
        invocation.started = true
        const command = commandLaunch(frame, runId)
        if (command) {
          const prior = this.listed.get(id)
          if (prior && !matchesListedLaunch(prior, toolUseId, command)) {
            this.listed.delete(id)
          }
          invocation.command = command
        }
      }
    }
    // A bare listing can precede the patch that confirms the move.
    const command = invocation.command
    if (command && (toolUseId || (runId && runId === command.runId))) {
      command.backgrounded ||=
        subtype === 'background_tasks_changed' ||
        (subtype === 'task_started' && frame.is_backgrounded === true) ||
        (subtype === 'task_updated' && record(frame.patch)?.is_backgrounded === true)
    }
  }

  /** Each list is the full set, so a task that left it has ended even when that ending was lost.
   *  Claude before 2.1.292 sends the list first, so a terminal frame may still follow. One never
   *  listed proves nothing: its start may be newer. */
  private observeListed(
    message: Record<string, unknown>,
    next: Map<string, Launch>,
    selections: Map<string, Selection>
  ): void {
    if (!Array.isArray(message.tasks) || next.size !== message.tasks.length) {
      return
    }
    let complete = true
    for (const [id, launch] of next) {
      const current = this.get(id)
      if (!current?.command || current.monitor || selections.get(id)?.acceptsStart) {
        continue
      }
      // A stale entry cannot prove another command left. A named run may start next.
      complete = false
      if (!current.ended || (!launch.toolUseId && !launch.runId)) {
        next.delete(id)
      }
    }
    if (!complete) {
      for (const [id, launch] of next) {
        this.listed.set(id, launch)
      }
      return
    }
    this.unlisted.set(
      message,
      [...this.listed.keys()].filter(
        (id) => !next.has(id) && this.get(id)?.command?.backgrounded !== false
      )
    )
    this.listed = next
  }

  /** The tasks this frame, a full background list, no longer has. */
  unlistedBy(message: Record<string, unknown>): readonly string[] {
    return this.unlisted.get(message) ?? []
  }

  selection(
    message: Record<string, unknown>,
    id: string,
    rosterStart = false
  ): Selection | undefined {
    this.observe(message, rosterStart)
    return this.observations.get(message)?.get(id)
  }

  isStaleCommandUpdate(id: string, toolUseId?: string, runId?: string): boolean {
    const task = this.tasks.get(id)
    const command = task?.current.command
    if (!task || !command) {
      return false
    }
    if (toolUseId && toolUseId !== task.current.toolUseId) {
      return true
    }
    if (runId && command.runId) {
      return runId !== command.runId
    }
    // After reuse, a bare task ID no longer identifies a single launch.
    return !toolUseId && task.aliases.size > 1
  }

  get(id: string, run?: string): ClaudeTaskInvocation | undefined {
    const task = this.tasks.get(id)
    return run === undefined
      ? task?.current
      : (task?.aliases.get(run) ??
          (task?.current.toolUseId === undefined ? task?.current : undefined))
  }

  parentOf = (id: string, run?: string): string | undefined => {
    const task = this.tasks.get(id)
    const invocation = run === undefined ? task?.current : task?.aliases.get(run)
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

  rostered(id: string, { invocation }: Selection): boolean {
    return (
      invocation.subagent ??
      (this.savedAsSubagent(id) && !this.saved?.background(id, invocation.toolUseId))
    )
  }

  /** The saved tool call that launched a subagent, which its start carried. */
  savedLaunch(id: string): string | undefined {
    return this.saved?.launchOf?.(id)
  }

  excludeMonitor(id: string, run?: string): void {
    this.select(id, taskAliasId(run), true).invocation.monitor = true
  }

  settle(id: string, status: unknown, run?: string): void {
    const invocation = this.get(id, run)
    if (invocation) {
      invocation.started = false
      invocation.ended = { status: String(status), toolUseId: invocation.toolUseId }
      if (invocation === this.tasks.get(id)?.current) {
        // A new run can reuse the id, and no list has named that run yet.
        this.listed.delete(id)
      }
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
    this.notifications.clear()
    this.listed.clear()
    this.sends.clear()
    this.tasks.clear()
  }

  private select(
    id: string,
    run: string | undefined,
    start: boolean,
    mayResume = false
  ): Selection {
    let task = this.tasks.get(id)
    if (!task) {
      const latest = this.saved?.background(id)
      const current = this.recover(id, latest ? undefined : run)
      task = { current, aliases: new Map(), startedAt: 0 }
      if (current.toolUseId) {
        task.aliases.set(current.toolUseId, current)
        task.resumedAt = this.sends.get(current.toolUseId)
      }
      this.tasks.set(id, task)
    }
    let resumed = false
    let invocation = task.current
    if (run !== undefined && invocation.toolUseId !== undefined && invocation.toolUseId !== run) {
      const saved = this.saved?.background(id, run)
      invocation = task.aliases.get(run) ?? this.recover(id, run)
      const sent = this.sends.get(run)
      const canFollow =
        start ||
        (sent === undefined
          ? task.resumedAt === undefined
          : sent > (task.resumedAt ?? task.startedAt))
      if (!invocation.observed && saved?.toolUseId !== run) {
        // SendMessage rotates the tool ID before the prior ending, and a reattach can miss the start.
        resumed =
          mayResume &&
          canFollow &&
          (task.current.subagent ?? this.savedAsSubagent(id)) &&
          !task.current.excluded &&
          !task.current.ended &&
          !invocation.ended &&
          !invocation.excluded &&
          !this.saved?.canonical?.(run)
        if (resumed) {
          invocation.parentTaskId =
            invocation.reportedParentTaskId ?? task.current.parentTaskId ?? invocation.parentTaskId
          invocation.subagent = true
        }
        if (resumed || (start && (task.current.ended !== undefined || !task.current.observed))) {
          task.resumedAt = task.current.observed
            ? Math.max(sent ?? this.sends.size, task.resumedAt ?? 0)
            : sent
          task.current = invocation
        }
      }
      task.aliases.set(run, invocation)
    }
    const current = task.current === invocation
    const acceptsStart =
      current &&
      (invocation.ended === undefined ||
        (start &&
          (invocation.ended.status === 'completed' || invocation.ended.toolUseId === undefined)))
    return { invocation, current, resumed, acceptsStart }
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
