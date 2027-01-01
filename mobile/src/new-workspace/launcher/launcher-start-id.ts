import * as z from 'zod'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  flushDurableDraftFields,
  loadDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { draftTextHash } from '../../drafts/durable-draft-rows'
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

/** Ids whose answer is still on its way: the same text sent meanwhile is another task. */
const waiting = new Set<string>()

/** The computer refuses an id this old. */
const isExpired = (id: string) =>
  Date.now() - (parseAgentSessionOperationTimestamp(id) ?? 0) >
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS

/**
 * The id a task starts under, saved before it goes out. Started again, also after the app was closed,
 * the task keeps it, and the computer opens the agent that already runs.
 */
export async function reserveLauncherStartId(
  key: string,
  target: string,
  text: string
): Promise<LauncherStartId> {
  const saved = readSavedStart(readDurableDraftFields(key).start)
  const textHash = draftTextHash(text)
  if (
    saved?.target === target &&
    saved.textHash === textHash &&
    !waiting.has(saved.id) &&
    !isExpired(saved.id)
  ) {
    waiting.add(saved.id)
    return { id: saved.id, again: true }
  }
  const id = structuredSessionOperationId()
  waiting.add(id)
  updateDurableDraftField(
    key,
    'start',
    JSON.stringify({ id, target, textHash } satisfies SavedStart)
  )
  await flushDurableDraftFields(key)
  return { id, again: false }
}

/** A start that outlived its launcher must not drop the id of the next one. */
export function releaseLauncherStartId(key: string, id: string): void {
  if (readSavedStart(readDurableDraftFields(key).start)?.id === id) {
    updateDurableDraftField(key, 'start', '')
  }
}

/** Another screen may have used the launcher since it closed here: its text is read before the row is written. */
export async function releaseLeftLauncherStartId(
  key: string,
  hostId: string | undefined,
  id: string
): Promise<void> {
  if (await loadDurableDraftFields(key, hostId, 'retry')) {
    releaseLauncherStartId(key, id)
  }
}

/** The start ended, with an answer or without one. */
export const stopAwaitingLauncherStart = (id: string) => void waiting.delete(id)

/** Cleared text typed again is a new task, unless a send may still put the cleared text back. */
export function forgetClearedLauncherStart(key: string): void {
  const { prompt, sending, start } = readDurableDraftFields(key)
  if (start && !sending && !prompt?.trim()) {
    updateDurableDraftField(key, 'start', '')
  }
}
