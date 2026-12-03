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
        if (this.reads.size < MAX_RECOVERED_CHILDREN) {
          this.reads.add(id)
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
  }

  private recover(childThreadId: string): void {
    const parentThreadId = this.deps.executions.spawnerOf(childThreadId)
    if (!parentThreadId || !this.deps.isCurrent()) {
      return
    }
    if (this.reads.has(childThreadId) || this.reads.size >= MAX_RECOVERED_CHILDREN) {
      return
    }
    this.reads.add(childThreadId)
    const signal = this.abort.signal
    this.queue = this.queue.then(async () => {
      try {
        if (signal.aborted || !this.deps.isCurrent()) {
          return
        }
        const assignment = await readCodexSubagentAssignment({
          ...this.deps,
          childThreadId,
          parentThreadId,
          signal
        })
        if (!signal.aborted && this.deps.isCurrent() && assignment) {
          this.deps.publish(assignment)
        }
      } catch {
        // A missing or still-buffered rollout cannot interrupt a running helper.
      }
    })
  }
}
