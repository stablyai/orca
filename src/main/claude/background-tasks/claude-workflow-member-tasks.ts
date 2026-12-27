import { classifyClaudeBackgroundTaskKind } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-kind'
import {
  record,
  taskAliasId,
  taskId,
  terminalClaudeTaskRunState
} from './claude-background-task-frames'

/**
 * Commands run by a workflow's agents. Claude tags one as a subagent's only where it starts, names no
 * owner, and moves it to the background after two minutes, when it would read as the chat's own.
 */
export class ClaudeWorkflowMemberTasks {
  private readonly workflows = new Set<string>()
  private readonly ended = new Set<string>()
  /** Each member's launch, with the workflows that were open when it started. */
  private readonly members = new Map<string, { call: string | undefined; owners: Set<string> }>()

  /** Members Claude has backgrounded, to show if they outlive their workflow. */
  private readonly backgrounded = new Set<string>()

  /** Returns the `live` backgrounded commands this frame's ending leaves without a workflow. */
  observe<T>(
    message: Record<string, unknown>,
    live: ReadonlyMap<string, T>,
    ownerOf?: (toolUseId: string) => string | null
  ): [string, T][] {
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      this.observeRoster(message.tasks)
      return []
    }
    const id = message.type === 'system' ? taskId(message) : null
    if (!id) {
      return []
    }
    if (message.subtype === 'task_started') {
      if (classifyClaudeBackgroundTaskKind(message.task_type) === 'workflow') {
        this.ended.delete(id)
        this.workflows.add(id)
        return []
      }
      const call = taskAliasId(message.tool_use_id)
      const known = this.members.get(id)
      // A replayed start changes nothing; a new launch says again whose it is.
      if (known && known.call === call) {
        return []
      }
      this.release(id)
      if (
        this.workflows.size > 0 &&
        message.owned_by_subagent === true &&
        classifyClaudeBackgroundTaskKind(message.task_type) !== 'agent' &&
        !taskAliasId(message.parent_task_id) &&
        !(call && ownerOf?.(call))
      ) {
        this.members.set(id, { call, owners: new Set(this.workflows) })
      }
      return []
    }
    const ended =
      message.subtype === 'task_notification' ||
      (message.subtype === 'task_updated' &&
        terminalClaudeTaskRunState(record(message.patch)?.status) !== null)
    if (!ended) {
      return []
    }
    this.ended.add(id)
    this.backgrounded.delete(id)
    if (!this.workflows.delete(id)) {
      return []
    }
    const outlived: [string, T][] = []
    // What outlives every workflow it could belong to has no row to stand for it, so it shows again.
    for (const [member, { owners }] of this.members) {
      owners.delete(id)
      if (owners.size === 0) {
        const task = this.backgrounded.has(member) ? live.get(member) : undefined
        if (task !== undefined) {
          outlived.push([member, task])
        }
        this.release(member)
      }
    }
    return outlived
  }

  private release(id: string): void {
    this.members.delete(id)
    this.backgrounded.delete(id)
  }

  /** The task as its workflow's: never the chat's own background work. */
  claim<T extends { backgrounded: boolean }>(id: string, task: T): T {
    if (!task.backgrounded || !this.members.has(id)) {
      return task
    }
    this.backgrounded.add(id)
    return { ...task, backgrounded: false }
  }

  /** A kept agent's workflow is named only by the roster: its start is not replayed after a restart. */
  private observeRoster(tasks: unknown): void {
    for (const entry of Array.isArray(tasks) ? tasks : []) {
      const task = record(entry)
      const id = task && taskId(task)
      if (
        id &&
        !this.ended.has(id) &&
        classifyClaudeBackgroundTaskKind(task.task_type) === 'workflow'
      ) {
        this.workflows.add(id)
      }
    }
  }

  has(id: string): boolean {
    return this.members.has(id)
  }

  clear(): void {
    this.workflows.clear()
    this.ended.clear()
    this.members.clear()
    this.backgrounded.clear()
  }
}
