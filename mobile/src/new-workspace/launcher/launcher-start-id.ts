import * as z from 'zod'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  flushDurableDraftFields,
  isDurableDraftLoaded,
  loadDurableDraftFields,
  persistDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import {
  draftTextHash,
  durableDraftRowKey,
  splitDraftRowKey
} from '../../drafts/durable-draft-rows'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'

const savedStartSchema = z.object({ id: z.string(), target: z.string(), textHash: z.string() })
type SavedStart = z.infer<typeof savedStartSchema>

/** `again`: this task went out under the id before, and its answer never came. */
export type LauncherStartId = { id: string; again: boolean }

function readSavedStart(saved: string | undefined): SavedStart | null {
  try {
    return saved ? savedStartSchema.parse(JSON.parse(saved)) : null
  } catch {
    return null
  }
}

function launcherStartRow(key: string): { startKey: string; hostId: string | undefined } {
  const { hostId, storeKey } = splitDraftRowKey(key)
  return {
    startKey: durableDraftRowKey(hostId, 'workspaceCreateStart', '', storeKey),
    hostId: hostId || undefined
  }
}

/** Sibling row for the reserved start id so it never pushes a near-limit prompt over the store cap. */
export const launcherStartKey = (key: string): string => launcherStartRow(key).startKey

/** Ids whose answer is still on its way: the same text sent meanwhile is another task. */
const waiting = new Set<string>()
const reserving = new Map<string, number>()
const lastSaved = new Map<string, SavedStart>()
const pendingFlushes = new Map<string, Promise<void>>()
const startRowQueues = new Map<string, Promise<void>>()

function serializeStartRow<T>(startKey: string, task: () => Promise<T>): Promise<T> {
  const previous = startRowQueues.get(startKey) ?? Promise.resolve()
  const next = previous.then(task, task)
  const settled = next.then(
    () => {},
    () => {}
  )
  startRowQueues.set(startKey, settled)
  void settled.finally(() => {
    if (startRowQueues.get(startKey) === settled) {
      startRowQueues.delete(startKey)
    }
  })
  return next
}

/** The computer refuses an id this old. */
const isExpired = (id: string) =>
  Date.now() - (parseAgentSessionOperationTimestamp(id) ?? 0) >
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS

async function readStartRow(
  startKey: string,
  hostId: string | undefined
): Promise<SavedStart | null> {
  const existing = readSavedStart(readDurableDraftFields(startKey).start)
  if (existing && !lastSaved.has(startKey)) {
    lastSaved.set(startKey, existing)
  }
  const loaded = await loadDurableDraftFields(startKey, hostId, 'retry')
  if (loaded) {
    const saved = readSavedStart(readDurableDraftFields(startKey).start)
    if (saved) {
      lastSaved.set(startKey, saved)
    } else {
      lastSaved.delete(startKey)
    }
    return saved
  }
  return readSavedStart(readDurableDraftFields(startKey).start) ?? lastSaved.get(startKey) ?? null
}

function clearStartRow(startKey: string, hostId: string | undefined): void {
  lastSaved.delete(startKey)
  // Refresh idle-empty or unread rows before marking touched so cross-screen writes or retry backoffs still clear.
  if (!isDurableDraftLoaded(startKey) || (hostId && !readDurableDraftFields(startKey).start)) {
    void loadDurableDraftFields(startKey, hostId, 'retry')
  }
  updateDurableDraftField(startKey, 'start', '', hostId)
  const flush = flushDurableDraftFields(startKey)
  pendingFlushes.set(startKey, flush)
  void flush.finally(() => {
    if (pendingFlushes.get(startKey) === flush) {
      pendingFlushes.delete(startKey)
    }
  })
}

export async function flushLauncherStart(key: string): Promise<void> {
  await pendingFlushes.get(launcherStartKey(key))
}

/**
 * The id a task starts under, saved before it goes out. Started again, also after the app was closed,
 * the task keeps it, and the computer opens the agent that already runs.
 */
export async function reserveLauncherStartId(
  key: string,
  target: string,
  text: string
): Promise<LauncherStartId> {
  const { startKey, hostId } = launcherStartRow(key)
  reserving.set(startKey, (reserving.get(startKey) ?? 0) + 1)
  try {
    return await serializeStartRow(startKey, async () => {
      const fromStartRow = await readStartRow(startKey, hostId)
      const saved = fromStartRow ?? readSavedStart(readDurableDraftFields(key).start)
      const textHash = draftTextHash(text)
      if (
        saved?.target === target &&
        saved.textHash === textHash &&
        !waiting.has(saved.id) &&
        !isExpired(saved.id)
      ) {
        waiting.add(saved.id)
        // Migrate a legacy prompt-row start into the sibling row so editing the prompt can't push it over cap.
        if (!fromStartRow && readDurableDraftFields(key).start) {
          lastSaved.set(startKey, saved)
          updateDurableDraftField(startKey, 'start', JSON.stringify(saved), hostId)
          if (await persistDurableDraftFields(startKey)) {
            updateDurableDraftField(key, 'start', '', hostId)
            await flushDurableDraftFields(key)
          }
        } else if (isDurableDraftLoaded(key)) {
          await flushDurableDraftFields(key)
        }
        return { id: saved.id, again: true }
      }
      const id = structuredSessionOperationId()
      waiting.add(id)
      const hadLegacy = Boolean(readDurableDraftFields(key).start)
      if (hadLegacy) {
        updateDurableDraftField(key, 'start', '', hostId)
      }
      const next: SavedStart = { id, target, textHash }
      lastSaved.set(startKey, next)
      updateDurableDraftField(startKey, 'start', JSON.stringify(next), hostId)
      await Promise.all([
        flushDurableDraftFields(startKey),
        hadLegacy || isDurableDraftLoaded(key) ? flushDurableDraftFields(key) : undefined
      ])
      return { id, again: false }
    })
  } finally {
    const remaining = (reserving.get(startKey) ?? 1) - 1
    if (remaining > 0) {
      reserving.set(startKey, remaining)
    } else {
      reserving.delete(startKey)
    }
  }
}

/** A start that outlived its launcher must not drop the id of the next one. */
export async function releaseLauncherStartId(key: string, id: string): Promise<void> {
  const { startKey, hostId } = launcherStartRow(key)
  return serializeStartRow(startKey, async () => {
    const hadLegacy =
      !waiting.has(id) && readSavedStart(readDurableDraftFields(key).start)?.id === id
    if (hadLegacy) {
      updateDurableDraftField(key, 'start', '', hostId)
    }
    const saved = await readStartRow(startKey, hostId)
    const clearsStart = saved?.id === id && !waiting.has(id)
    if (clearsStart) {
      clearStartRow(startKey, hostId)
    }
    await Promise.all([
      clearsStart ? flushLauncherStart(key) : undefined,
      hadLegacy ? flushDurableDraftFields(key) : undefined
    ])
  })
}

/** The start ended, with an answer or without one. */
export const stopAwaitingLauncherStart = (id: string) => void waiting.delete(id)

/** Cleared text typed again is a new task, unless a send may still put the cleared text back. */
export function forgetClearedLauncherStart(key: string): void {
  if (!isDurableDraftLoaded(key)) {
    return
  }
  const { prompt, sending, start } = readDurableDraftFields(key)
  if (sending || prompt?.trim()) {
    return
  }
  const { startKey, hostId } = launcherStartRow(key)
  if (start) {
    updateDurableDraftField(key, 'start', '', hostId)
  }
  if (
    hostId ||
    !isDurableDraftLoaded(startKey) ||
    readDurableDraftFields(startKey).start ||
    lastSaved.has(startKey)
  ) {
    clearStartRow(startKey, hostId)
  }
}

/** Once another task is sent, the saved one is no longer a retry; a start still waiting keeps its id. */
export function forgetEarlierLauncherStart(key: string): void {
  const { startKey, hostId } = launcherStartRow(key)
  if (reserving.has(startKey)) {
    return
  }
  const legacy = readSavedStart(readDurableDraftFields(key).start)
  if (legacy && !waiting.has(legacy.id)) {
    updateDurableDraftField(key, 'start', '', hostId)
  }
  const raw = readDurableDraftFields(startKey).start
  const saved = readSavedStart(raw) ?? lastSaved.get(startKey) ?? null
  if (saved && waiting.has(saved.id)) {
    return
  }
  if (hostId || !isDurableDraftLoaded(startKey) || raw || lastSaved.has(startKey)) {
    clearStartRow(startKey, hostId)
  }
}
