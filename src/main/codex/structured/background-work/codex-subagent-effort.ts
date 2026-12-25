import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

const SUBAGENT_EFFORT_READ_CONCURRENCY = 8
const SUBAGENT_EFFORT_TIMEOUT_MS = 10_000
const EMPTY_THREADS: readonly string[] = []

/** Queues each working child with a withheld ambiguous effort at most once per session. */
export class CodexSubagentEffortChecks {
  private readonly pending = new Set<string>()
  private readonly requested = new Set<string>()

  noteWorking(threadId: string): void {
    if (!this.requested.has(threadId)) {
      this.requested.add(threadId)
      this.pending.add(threadId)
    }
  }

  take(): readonly string[] {
    if (this.pending.size === 0) {
      return EMPTY_THREADS
    }
    const threads = [...this.pending]
    this.pending.clear()
    return threads
  }

  clear(): void {
    this.pending.clear()
    this.requested.clear()
  }
}

type CodexSubagentEffortRpc = Pick<CodexAppServerConnection, 'request'>
type SessionEffortQueue = { pending: string[]; active: number }

const sessionEffortQueues = new WeakMap<CodexSession, SessionEffortQueue>()

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Reads the child thread's configured effort (unresolved, so Persistent stays "persistent"). */
export async function readCodexSubagentEffort(
  rpc: CodexSubagentEffortRpc,
  threadId: string,
  timeoutMs: number | undefined
): Promise<string | null> {
  const reply = readRecord(
    await rpc.request(
      'thread/read',
      { threadId, includeTurns: false },
      { timeoutMs: Math.min(timeoutMs ?? SUBAGENT_EFFORT_TIMEOUT_MS, SUBAGENT_EFFORT_TIMEOUT_MS) }
    )
  )
  return nonEmptyString(readRecord(reply.thread).reasoningEffort)
}

/** Resolves withheld ambiguous spawn efforts (e.g. "disabled" from Persistent) via `thread/read`. */
export function resolveCodexSubagentEfforts(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  session: CodexSession,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): void {
  if (sessions.get(sessionId) !== session || session.ended) {
    return
  }
  const threadIds = session.backgroundTasks.takePendingSubagentEfforts()
  if (threadIds.length === 0) {
    return
  }
  const isCurrent = (): boolean => sessions.get(sessionId) === session && !session.ended
  let queue = sessionEffortQueues.get(session)
  if (!queue) {
    queue = { pending: [], active: 0 }
    sessionEffortQueues.set(session, queue)
  }
  queue.pending.push(...threadIds)
  const drain = async (state: SessionEffortQueue): Promise<void> => {
    try {
      for (
        let threadId = state.pending.shift();
        threadId !== undefined;
        threadId = state.pending.shift()
      ) {
        if (!isCurrent()) {
          state.pending.length = 0
          return
        }
        if (!session.backgroundTasks.hasPendingSubagentEffort(threadId)) {
          continue
        }
        let effort: string | null = null
        try {
          effort = await readCodexSubagentEffort(
            session.connection,
            threadId,
            deps.requestTimeoutMs
          )
        } catch (error: unknown) {
          if (isCurrent()) {
            deps.logger?.warn('Codex subagent configured effort could not be read', {
              scope: 'codex-subagent-effort',
              sessionId,
              threadId,
              error
            })
          }
        }
        if (!isCurrent()) {
          state.pending.length = 0
          return
        }
        try {
          session.backgroundTasks.settleSubagentEffort(threadId, effort)
          session.backgroundTasks.publishChildWork()
        } catch (error: unknown) {
          deps.logger?.warn('Codex subagent effort could not be published', {
            scope: 'codex-subagent-effort',
            sessionId,
            threadId,
            error
          })
        }
      }
    } finally {
      state.active -= 1
    }
  }
  while (queue.active < SUBAGENT_EFFORT_READ_CONCURRENCY && queue.pending.length > 0) {
    queue.active += 1
    void drain(queue)
  }
}
