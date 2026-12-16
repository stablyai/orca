import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexSubagentAssignment } from '../../history/rollouts/codex-subagent-assignment-read'
import type { CodexRecoveredAssignment } from '../../history/rollouts/codex-subagent-assignment-records'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexBackgroundTaskEvent } from './codex-background-task-frames'
import type { CodexSubagentExecutions } from './codex-subagent-executions'
import { readCodexCollabAgentToolCall } from '../items/codex-collab-agent-tool-call'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'

const MAX_RECOVERED_CHILDREN = 128

/** Recovery runs serially after child work starts; it adds no polling or whole-account scan. */
export class CodexSubagentAssignmentRecovery {
  private abort = new AbortController()
  private queue: Promise<void> = Promise.resolve()
  private readonly reads = new Set<string>()
  private readonly inline = new Set<string>()
  private readonly attempts = new Map<string, number>()

  constructor(
    private readonly deps: {
      primaryThreadId: string
      executions: Pick<CodexSubagentExecutions, 'spawnerOf'>
      connection: Pick<CodexAppServerConnection, 'request'>
      codexHome: string
      wslDistro: string | null
      isCurrent: () => boolean
      publish: (assignment: CodexRecoveredAssignment) => boolean
    }
  ) {}

  observe(event: CodexBackgroundTaskEvent): void {
    if (event.method !== 'item/started' && event.method !== 'item/completed') {
      return
    }
    const item = readCodexThreadItem(readRecord(event.params).item)
    const call = item ? readCodexCollabAgentToolCall(item) : null
    if (call?.tool === 'spawnAgent' && call.prompt?.trim()) {
      for (const id of call.receiverThreadIds) {
        if (this.inline.size < MAX_RECOVERED_CHILDREN) {
          this.inline.add(id)
        }
      }
    }
    if (event.threadId !== this.deps.primaryThreadId) {
      this.recover(event.threadId)
    }
    if (call && item?.id.startsWith('kept-subagent:')) {
      call.receiverThreadIds.forEach((id) => this.recover(id))
    }
  }

  clear(): void {
    this.abort.abort()
    this.abort = new AbortController()
    this.reads.clear()
    this.inline.clear()
    this.attempts.clear()
  }

  private recover(childThreadId: string): void {
    const parentThreadId = this.deps.executions.spawnerOf(childThreadId)
    if (!parentThreadId || !this.deps.isCurrent()) {
      return
    }
    const attempts = this.attempts.get(childThreadId) ?? 0
    if (
      this.inline.has(childThreadId) ||
      this.reads.has(childThreadId) ||
      attempts >= 2 ||
      (!attempts && this.attempts.size >= MAX_RECOVERED_CHILDREN)
    ) {
      return
    }
    this.attempts.set(childThreadId, attempts + 1)
    this.reads.add(childThreadId)
    const signal = this.abort.signal
    this.queue = this.queue.then(async () => {
      try {
        if (signal.aborted || this.inline.has(childThreadId) || !this.deps.isCurrent()) {
          return
        }
        const assignment = await readCodexSubagentAssignment({
          ...this.deps,
          childThreadId,
          parentThreadId,
          signal
        })
        if (
          !signal.aborted &&
          this.deps.isCurrent() &&
          !this.inline.has(childThreadId) &&
          assignment &&
          this.deps.publish(assignment)
        ) {
          return
        }
        if (!signal.aborted) {
          this.reads.delete(childThreadId)
        }
      } catch {
        if (!signal.aborted) {
          this.reads.delete(childThreadId)
        }
        // A missing or still-buffered rollout cannot interrupt a running helper.
      }
    })
  }
}
