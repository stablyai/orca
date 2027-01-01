// A Perplexity worker is a session of its own: ACP only links it ("Started an agent: [name](url)") and never
// reports its work, so Orca reads it through the CLI while the chat is open.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import { PERPLEXITY_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/perplexity-dialect'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-observers'
import { perplexityChildItemUpdate } from './perplexity-child-session-items'
import { findPerplexityTask } from './perplexity-session-aliases'
import {
  createPerplexitySessionReader,
  perplexityTaskId,
  type PerplexitySessionReader
} from './perplexity-session-export'
import { createPerplexityWorkerLinks } from './perplexity-worker-links'

const POLL_MS = 3_000
const MAX_POLL_MS = 15_000
/** How long a finished worker is rechecked after the main agent writes to it. */
const RECHECK_MS = 20_000
const MAX_FAILURES = 5
const READS_AT_ONCE = 4

const rootUpdateSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.string(),
    toolCallId: z.string().optional().catch(undefined),
    name: z.string().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    status: z.string().optional().catch(undefined),
    content: z.looseObject({ text: z.string() }).optional().catch(undefined)
  })
)

type Worker = {
  id: string
  label: string
  parentId?: string
  state?: NativeChatSubagentState
  /** Not seen starting, so its first reports carry the saved session's own times. */
  past?: { startedAt?: number; updatedAt?: number }
  emitted: Set<string>
  failures: number
  /** When its last finished read began; one that began inside the recheck window may be stale. */
  readAt: number
  recheckUntil: number
}

const newWorker = (id: string, label: string, from: Pick<Worker, 'parentId' | 'past'>): Worker => ({
  id,
  label,
  ...from,
  emitted: new Set(),
  failures: 0,
  readAt: 0,
  recheckUntil: 0
})

const isDue = (worker: Worker): boolean =>
  worker.state === undefined || worker.state === 'working' || worker.recheckUntil > worker.readAt

/** Finds the workers a reopened chat started earlier; its replay is not live, so they come from its saved
 *  session. After repeated failures only workers started from now on show. */
function createSavedWorkerSearch(
  input: Parameters<AcpChildSessionObserverFactory>[0],
  reader: PerplexitySessionReader
) {
  let failures = 0
  const search = {
    pending: input.reopening ?? input.deferred === true,
    retryDelay: () => POLL_MS * 2 ** failures,
    async run(): Promise<{ id: string; label: string }[]> {
      try {
        const task = await findPerplexityTask(input.launch.env, input.providerSessionId)
        const items = task ? (await reader.read(task)).items : []
        search.pending = false
        return items.flatMap((item) => {
          const id = item.kind === 'subagent' ? perplexityTaskId(item.url) : undefined
          return id ? [{ id, label: item.title?.trim() || 'Agent' }] : []
        })
      } catch {
        failures += 1
        search.pending = failures < MAX_FAILURES
        return []
      }
    }
  }
  return search
}

export const observePerplexityChildSessions: AcpChildSessionObserverFactory = (
  input
): AcpChildSessionObserver => {
  const { providerSessionId, emit, now } = input
  const abort = new AbortController()
  const reader = createPerplexitySessionReader(input.launch, abort.signal)
  const workers = new Map<string, Worker>()
  // The latest `message_agent` deadline, for workers found after the call.
  let messagedRecheckUntil = 0
  const saved = createSavedWorkerSearch(input, reader)
  let started = input.deferred !== true
  let paused = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  let changedAt = now()

  const canEmit = (): boolean => started && !paused && !abort.signal.aborted
  const report = (worker: Worker, payload: Record<string, unknown>): void => {
    const at = payload.state === 'working' ? worker.past?.startedAt : worker.past?.updatedAt
    emit(PERPLEXITY_CHILD_UPDATE_METHOD, {
      rootSessionId: providerSessionId,
      childSessionId: worker.id,
      label: worker.label,
      ...(worker.parentId ? { parentSessionId: worker.parentId } : {}),
      ...(at === undefined ? {} : { at: Math.min(at, now()) }),
      ...payload
    })
  }
  const setState = (worker: Worker, state: NativeChatSubagentState): void => {
    if (worker.state === state) {
      return
    }
    // Only a fresh start reopens a worker that had ended.
    const restarted = worker.state !== undefined && state === 'working'
    worker.state = state
    changedAt = now()
    report(worker, { type: 'status', state, ...(restarted ? { started: true } : {}) })
  }

  const addWorker = (...args: Parameters<typeof newWorker>): Worker => {
    const worker = workers.get(args[0]) ?? newWorker(...args)
    worker.recheckUntil = Math.max(worker.recheckUntil, messagedRecheckUntil)
    workers.set(worker.id, worker)
    changedAt = now()
    return worker
  }

  const schedule = (delay?: number): void => {
    clearTimeout(timer)
    timer = undefined
    const due = [...workers.values()].some(isDue)
    if (!canEmit() || polling || !(saved.pending || due)) {
      return
    }
    // A quiet long run is read less often.
    const paced = due
      ? Math.min(MAX_POLL_MS, Math.max(POLL_MS, (now() - changedAt) / 20))
      : saved.retryDelay()
    timer = setTimeout(() => void poll(), delay ?? paced)
    timer.unref?.()
  }

  // A turn's steps are readable only once it ends, so they are read with the ending.
  const publishItems = async (worker: Worker): Promise<void> => {
    const { items, startedAt, updatedAt } = await reader.read(worker.id)
    if (!canEmit()) {
      return
    }
    if (worker.past) {
      worker.past = { startedAt, updatedAt }
    }
    for (const item of items) {
      // Publishing can fill the chat's queue and pause this; the rest is published on resume.
      if (!canEmit()) {
        return
      }
      if (worker.emitted.has(item.id)) {
        continue
      }
      const nestedId = item.kind === 'subagent' ? perplexityTaskId(item.url) : undefined
      if (nestedId) {
        addWorker(nestedId, item.title?.trim() || 'Agent', { parentId: worker.id, past: {} })
      }
      const update = nestedId ? null : perplexityChildItemUpdate(worker.id, item)
      if (update) {
        setState(worker, 'working')
        if (!canEmit()) {
          return
        }
        report(worker, { type: 'update', update })
      }
      worker.emitted.add(item.id)
    }
  }

  const readWorker = async (worker: Worker): Promise<void> => {
    const readAt = now()
    try {
      const state = await reader.state(worker.id)
      if (!canEmit()) {
        return
      }
      if (state === undefined) {
        worker.readAt = readAt
        return
      }
      if (
        worker.past ||
        (state !== 'working' && (worker.state !== state || worker.recheckUntil > worker.readAt))
      ) {
        await publishItems(worker)
        if (!canEmit()) {
          return
        }
      }
      setState(worker, state)
      worker.past = undefined
      worker.readAt = readAt
      worker.failures = 0
    } catch {
      worker.failures += 1
      if (worker.failures >= MAX_FAILURES && canEmit()) {
        worker.failures = 0
        worker.recheckUntil = 0
        setState(worker, 'unverifiable')
      }
    }
  }

  const poll = async (): Promise<void> => {
    if (polling || !canEmit()) {
      return
    }
    polling = true
    try {
      for (const { id, label } of saved.pending ? await saved.run() : []) {
        addWorker(id, label, { past: {} })
      }
      const due = [...workers.values()].filter(isDue)
      for (let at = 0; at < due.length && canEmit(); at += READS_AT_ONCE) {
        await Promise.all(due.slice(at, at + READS_AT_ONCE).map(readWorker))
      }
    } finally {
      polling = false
      schedule()
    }
  }

  // The chat's updates are followed while paused too, since they aren't sent again; only reports wait.
  const unannounced: { worker: Worker; callId?: string }[] = []
  const announce = (): void => {
    // Either report can pause this, so a worker stays queued until both are sent.
    while (canEmit() && unannounced.length > 0) {
      const next = unannounced[0]!
      const { worker, callId } = next
      if (callId) {
        next.callId = undefined
        // The CLI leaves the spawn call open, which would end as a failure with the turn.
        emit('session/update', {
          sessionId: providerSessionId,
          update: { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed' }
        })
        continue
      }
      unannounced.shift()
      setState(worker, 'working')
      schedule(POLL_MS)
    }
  }
  const links = createPerplexityWorkerLinks(({ id, label, callId }) => {
    unannounced.push({ worker: addWorker(id, label, {}), callId })
  })

  if (saved.pending) {
    schedule(0)
  }

  return {
    observeUpdate(raw) {
      const update = rootUpdateSchema.safeParse(raw).data
      if (!update) {
        return
      }
      const { sessionUpdate, name, title, toolCallId, status } = update
      if (sessionUpdate === 'agent_message_chunk') {
        links.replied(update.content?.text ?? '')
        announce()
      } else if (sessionUpdate === 'tool_call') {
        if (!name && title && toolCallId && status === 'in_progress') {
          links.spawnCalled(title, toolCallId)
        } else if (name === 'message_agent') {
          messagedRecheckUntil = now() + RECHECK_MS
          for (const worker of workers.values()) {
            worker.recheckUntil = messagedRecheckUntil
          }
          schedule(POLL_MS)
        }
      }
    },
    start() {
      started = true
      schedule(0)
    },
    pause() {
      paused = true
      clearTimeout(timer)
    },
    resume() {
      paused = false
      announce()
      schedule(0)
    },
    dispose() {
      abort.abort()
      clearTimeout(timer)
      workers.clear()
    }
  }
}
