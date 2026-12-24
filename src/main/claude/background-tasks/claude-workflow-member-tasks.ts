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
  /** Each member, with the workflows that were open when it started. */
  private readonly members = new Map<string, Set<string>>()

  observe(message: Record<string, unknown>, ownerOf?: (toolUseId: string) => string | null): void {
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      this.observeRoster(message.tasks)
      return
    }
    const id = message.type === 'system' ? taskId(message) : null
    if (!id) {
      return
    }
    if (message.subtype === 'task_started') {
      if (classifyClaudeBackgroundTaskKind(message.task_type) === 'workflow') {
        this.ended.delete(id)
        this.workflows.add(id)
        return
      }
      const call = taskAliasId(message.tool_use_id)
      if (
        this.workflows.size > 0 &&
        message.owned_by_subagent === true &&
        classifyClaudeBackgroundTaskKind(message.task_type) !== 'agent' &&
        !taskAliasId(message.parent_task_id) &&
        !(call && ownerOf?.(call))
      ) {
        this.members.set(id, new Set(this.workflows))
      }
      return
    }
    const ended =
      message.subtype === 'task_notification' ||
      (message.subtype === 'task_updated' &&
        terminalClaudeTaskRunState(record(message.patch)?.status) !== null)
    if (!ended) {
      return
    }
    this.ended.add(id)
    if (!this.workflows.delete(id)) {
      return
    }
    // What outlives every workflow it could belong to has no row to stand for it, so it shows again.
    for (const [member, owners] of this.members) {
      owners.delete(id)
      if (owners.size === 0) {
        this.members.delete(member)
      }
    }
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
  }
}
