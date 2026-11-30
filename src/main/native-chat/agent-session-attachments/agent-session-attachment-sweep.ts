// Claim checks and deletion marks arbitrate with sends in the same journal database.
// Retain claimed uploads while any recorded chat holds them; resume interrupted deletions on later sweeps.

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  fittedAttachmentOriginalId
} from './agent-session-attachment-references'
import { removeQuietly, type AgentSessionAttachmentStore } from './agent-session-attachment-store'

export const ABANDONED_PART_MAX_AGE_MS = 60 * 60 * 1000
export const UNCLAIMED_ATTACHMENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type AgentSessionAttachmentSweepFacts = {
  listBeingSwept: () => readonly string[] | Promise<readonly string[]>
  markForSweep: (uploadId: string, now: number) => boolean | Promise<boolean>
  finishSweep: (uploadId: string) => void | Promise<void>
  pruneClaims: () => void | Promise<void>
  /** Uploads waiting for a durable item mail recipient to claim them. */
  retention?: {
    isUnclaimed: (uploadId: string) => boolean | Promise<boolean>
    /** Null means a store that can retain uploads could not be read; keep every upload. */
    uploads: () => Promise<ReadonlySet<string> | null>
  }
  onUploadRemoved?: (uploadDir: string) => void
}

export type AgentSessionAttachmentSweepResult = { removed: string[] }

export async function sweepAgentSessionAttachments(
  store: AgentSessionAttachmentStore,
  facts: AgentSessionAttachmentSweepFacts,
  now = Date.now()
): Promise<AgentSessionAttachmentSweepResult> {
  const removed: string[] = []
  let retained: ReadonlySet<string> | null | undefined
  const remove = async (uploadDir: string): Promise<void> => {
    await removeQuietly(uploadDir)
    facts.onUploadRemoved?.(uploadDir)
  }
  for (const uploadId of await facts.listBeingSwept()) {
    const uploadDir = join(store.rootDir, uploadId)
    if (fittedAttachmentOriginalId(uploadId)) {
      if (
        store.isUploadInFlight(uploadId) ||
        !(await store.fittedImages.sweep(uploadId, () => removeQuietly(uploadDir)))
      ) {
        continue
      }
    } else {
      await remove(uploadDir)
    }
    await facts.finishSweep(uploadId)
  }
  for (const uploadId of await listDirectories(store.rootDir)) {
    if (store.isUploadInFlight(uploadId)) {
      continue
    }
    const uploadDir = join(store.rootDir, uploadId)
    const entries = await readdir(uploadDir).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!entries) {
      continue
    }
    const stored = entries.some((entry) => entry !== AGENT_SESSION_ATTACHMENT_PART_FILE)
    const ageMs = now - (await modifiedAt(uploadDir))
    if (fittedAttachmentOriginalId(uploadId)) {
      const maxAge = stored ? UNCLAIMED_ATTACHMENT_MAX_AGE_MS : ABANDONED_PART_MAX_AGE_MS
      if (
        ageMs > maxAge &&
        !store.isUploadInFlight(uploadId) &&
        (await store.fittedImages.sweep(uploadId, () => removeQuietly(uploadDir)))
      ) {
        removed.push(uploadDir)
      }
      continue
    }
    if (!stored) {
      // Recheck after the awaits: a content write may have reused this folder meanwhile.
      if (ageMs > ABANDONED_PART_MAX_AGE_MS && !store.isUploadInFlight(uploadId)) {
        await remove(uploadDir)
        removed.push(uploadDir)
      }
      continue
    }
    // Whichever lands first wins: claims retain uploads, sweep marks reject later claims.
    if (ageMs <= UNCLAIMED_ATTACHMENT_MAX_AGE_MS) {
      continue
    }
    if (retained === undefined && facts.retention) {
      if (!(await facts.retention.isUnclaimed(uploadId))) {
        continue
      }
      retained = await facts.retention.uploads()
    }
    if (
      retained === null ||
      retained?.has(uploadId) ||
      !(await facts.markForSweep(uploadId, now))
    ) {
      continue
    }
    await remove(uploadDir)
    await facts.finishSweep(uploadId)
    removed.push(uploadDir)
  }
  await facts.pruneClaims()
  return { removed }
}

async function listDirectories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

async function modifiedAt(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export type AgentSessionAttachmentSweeper = { stop: () => void }

/** Retry failed background sweeps without blocking host work. */
export function startAgentSessionAttachmentSweeps(
  store: AgentSessionAttachmentStore,
  facts: AgentSessionAttachmentSweepFacts,
  options: {
    initialDelayMs: number
    intervalMs: number
    onError: (error: unknown) => void
  }
): AgentSessionAttachmentSweeper {
  let running = false
  let stopped = false
  const run = (): void => {
    if (running || stopped) {
      return
    }
    running = true
    void sweepAgentSessionAttachments(store, facts)
      .catch(options.onError)
      .finally(() => {
        running = false
      })
  }
  const initial = setTimeout(run, options.initialDelayMs)
  const interval = setInterval(run, options.intervalMs)
  initial.unref?.()
  interval.unref?.()
  return {
    stop: () => {
      stopped = true
      clearTimeout(initial)
      clearInterval(interval)
    }
  }
}
