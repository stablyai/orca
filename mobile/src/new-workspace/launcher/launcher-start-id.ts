import * as z from 'zod'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  flushDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'

const savedStartSchema = z.object({ id: z.string(), target: z.string(), text: z.string() })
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
  if (saved?.target === target && saved.text === text && !isExpired(saved.id)) {
    return { id: saved.id, again: true }
  }
  const id = structuredSessionOperationId()
  updateDurableDraftField(key, 'start', JSON.stringify({ id, target, text } satisfies SavedStart))
  await flushDurableDraftFields(key)
  return { id, again: false }
}

/** A start that outlived its launcher must not drop the id of the next one. */
export function releaseLauncherStartId(key: string, id: string): void {
  if (readSavedStart(readDurableDraftFields(key).start)?.id === id) {
    updateDurableDraftField(key, 'start', '')
  }
}
