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
  recheckUntil: number
}

/** The workers a reopened chat started earlier; its replay is not live, so they come from its saved session. */
async function savedWorkers(
  env: NodeJS.ProcessEnv,
  providerSessionId: string,
  reader: PerplexitySessionReader
): Promise<{ id: string; label: string }[]> {
  const task = await findPerplexityTask(env, providerSessionId)
  const items = task ? (await reader.read(task)).items : []
  return items.flatMap((item) => {
    const id = item.kind === 'subagent' ? perplexityTaskId(item.url) : undefined
    return id ? [{ id, label: item.title?.trim() || 'Agent' }] : []
  })
}

export const observePerplexityChildSessions: AcpChildSessionObserverFactory = (
  input
): AcpChildSessionObserver => {
  const { providerSessionId, emit, now } = input
  const abort = new AbortController()
  const reader = createPerplexitySessionReader(input.launch.env, abort.signal)
  const workers = new Map<string, Worker>()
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
  const isDue = (worker: Worker): boolean =>
    worker.state === undefined || worker.state === 'working' || worker.recheckUntil > now()

  const addWorker = (
    id: string,
    label: string,
    from: Pick<Worker, 'parentId' | 'past'>
  ): Worker => {
    const known = workers.get(id)
    if (known) {
      return known
    }
    const worker: Worker = {
      id,
      label,
      ...from,
      emitted: new Set(),
      failures: 0,
      recheckUntil: 0
    }
    workers.set(id, worker)
    changedAt = now()
    return worker
  }

  const schedule = (delay?: number): void => {
    clearTimeout(timer)
    timer = undefined
    if (!canEmit() || polling || ![...workers.values()].some(isDue)) {
      return
    }
    // A quiet long run is read less often.
    const paced = Math.min(MAX_POLL_MS, Math.max(POLL_MS, (now() - changedAt) / 20))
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
      if (worker.emitted.has(item.id)) {
        continue
      }
      worker.emitted.add(item.id)
      const nestedId = item.kind === 'subagent' ? perplexityTaskId(item.url) : undefined
      if (nestedId) {
        addWorker(nestedId, item.title?.trim() || 'Agent', { parentId: worker.id, past: {} })
        continue
      }
      const update = perplexityChildItemUpdate(worker.id, item)
      if (!update) {
        continue
      }
      if (worker.state !== 'working') {
        setState(worker, 'working')
      }
      report(worker, { type: 'update', update })
    }
  }

  const readWorker = async (worker: Worker): Promise<void> => {
    try {
      const state = await reader.state(worker.id)
      if (!canEmit() || state === undefined) {
        return
      }
      if (
        worker.past ||
        (state !== 'working' && (worker.state !== state || worker.recheckUntil > 0))
      ) {
        await publishItems(worker)
        if (!canEmit()) {
          return
        }
      }
      setState(worker, state)
      worker.past = undefined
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
      const due = [...workers.values()].filter(isDue)
      for (let at = 0; at < due.length && canEmit(); at += READS_AT_ONCE) {
        await Promise.all(due.slice(at, at + READS_AT_ONCE).map(readWorker))
      }
    } finally {
      polling = false
      schedule()
    }
  }

  const links = createPerplexityWorkerLinks(({ id, label, callId }) => {
    // The CLI leaves the spawn call open, which would end as a failure with the turn.
    emit('session/update', {
      sessionId: providerSessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed' }
    })
    setState(addWorker(id, label, {}), 'working')
    schedule(POLL_MS)
  })

  if (input.reopening ?? input.deferred) {
    void savedWorkers(input.launch.env, providerSessionId, reader)
      .then((saved) => {
        for (const { id, label } of saved) {
          addWorker(id, label, { past: {} })
        }
        schedule(0)
      })
      // Without the saved session, only workers started from now on show.
      .catch(() => {})
  }

  return {
    observeUpdate(raw) {
      const update = rootUpdateSchema.safeParse(raw).data
      if (!update || !canEmit()) {
        return
      }
      const { sessionUpdate, name, title, toolCallId, status } = update
      if (sessionUpdate === 'agent_message_chunk') {
        links.replied(update.content?.text ?? '')
      } else if (sessionUpdate === 'tool_call') {
        if (!name && title && toolCallId && status === 'in_progress') {
          links.spawnCalled(title, toolCallId)
        } else if (name === 'message_agent') {
          for (const worker of workers.values()) {
            worker.recheckUntil = now() + RECHECK_MS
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
      schedule(0)
    },
    dispose() {
      abort.abort()
      clearTimeout(timer)
      workers.clear()
    }
  }
}
