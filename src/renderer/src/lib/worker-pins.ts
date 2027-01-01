// The workers the owner pinned to the top of a chat's list, on this device.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const KEY = 'orca.workerPins.v1'
const RETRY_MS = 10_000

type WorkerPin = { chat: string; dispatchId: string }

const NONE: readonly WorkerPin[] = []
const changes = createListenerSet()
let pins: readonly WorkerPin[] | null = null

function isPin(value: unknown): value is WorkerPin {
  return (
    typeof value === 'object' &&
    value !== null &&
    'chat' in value &&
    typeof value.chat === 'string' &&
    'dispatchId' in value &&
    typeof value.dispatchId === 'string'
  )
}

function read(): readonly WorkerPin[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter(isPin) : NONE
  } catch {
    return NONE
  }
}

function subscribe(listener: () => void): () => void {
  const onStorage = ({ key }: StorageEvent): void => {
    if (key === null || key === KEY) {
      pins = read()
      listener()
    }
  }
  // Another window may have changed the pins while nothing here listened.
  pins = read()
  window.addEventListener('storage', onStorage)
  const unsubscribe = changes.subscribe(listener)
  return () => {
    window.removeEventListener('storage', onStorage)
    unsubscribe()
  }
}

const snapshot = (): readonly WorkerPin[] => (pins ??= read())

/** False when it could not be saved. */
export function toggleWorkerPin(chat: string, dispatchId: string): boolean {
  // From storage, so a pin made in another window is never written over.
  const saved = read()
  const rest = saved.filter((pin) => pin.dispatchId !== dispatchId)
  const next = rest.length < saved.length ? rest : [...saved, { chat, dispatchId }]
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    toast.error(translate('bots.pins.saveFailed', 'Could not save pins on this device.'))
    return false
  }
  pins = next
  changes.notify()
  return true
}

type PinnedWorkers = {
  /** The chat's pinned Dispatches. */
  pinned: ReadonlySet<string>
  /** The feed, then any pinned worker too old for it. */
  workers: readonly OrchestrationSessionWorker[]
}

export function useWorkerPins(
  chat: string | undefined,
  target: RuntimeClientTarget,
  feed: readonly OrchestrationSessionWorker[]
): PinnedWorkers {
  const saved = useSyncExternalStore(subscribe, snapshot)
  const own = useMemo(() => saved.filter((pin) => pin.chat === chat), [saved, chat])
  const [older, setOlder] = useState<readonly OrchestrationSessionWorker[]>([])
  const [failures, setFailures] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const missing = useMemo(() => {
    const inFeed = new Set(feed.map((worker) => worker.dispatchId))
    // An empty feed has not loaded yet: the panel shows only for a chat with workers.
    return feed.length === 0 ? NONE : own.filter((pin) => !inFeed.has(pin.dispatchId))
  }, [own, feed])
  // The feed changes on every status update; the pins it lacks rarely do.
  const missingIds = JSON.stringify(missing.map((pin) => pin.dispatchId))

  useEffect(() => {
    const ids: string[] = JSON.parse(missingIds)
    if (!chat || ids.length === 0) {
      return
    }
    let current = true
    void Promise.allSettled(
      ids.map((query) =>
        callRuntimeRpc(
          target,
          ORCHESTRATION_SESSION_WORKERS_METHOD,
          { session: chat, query },
          { suppressFeatureInteraction: true }
        )
      )
    ).then((answers) => {
      if (current) {
        if (answers.some((answer) => answer.status === 'rejected')) {
          setFailures((count) => count + 1)
        }
        setOlder((before) =>
          answers.flatMap((answer, index) =>
            (answer.status === 'fulfilled' ? answer.value.workers : before).filter(
              (worker) => worker.dispatchId === ids[index]
            )
          )
        )
      }
    })
    return () => {
      current = false
    }
  }, [chat, target, missingIds, attempt])

  // A feed whose workers did not change says nothing on reconnect, so a failed lookup asks again on a timer.
  useEffect(() => {
    if (failures === 0) {
      return
    }
    const timer = setTimeout(() => setAttempt(failures), RETRY_MS)
    return () => clearTimeout(timer)
  }, [failures])

  return useMemo(() => {
    const byId = new Map(older.map((worker) => [worker.dispatchId, worker]))
    const found = missing.flatMap((pin) => byId.get(pin.dispatchId) ?? [])
    return {
      pinned: new Set(own.map((pin) => pin.dispatchId)),
      workers: found.length > 0 ? [...feed, ...found] : feed
    }
  }, [own, older, missing, feed])
}
