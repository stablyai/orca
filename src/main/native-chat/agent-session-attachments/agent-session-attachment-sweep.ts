import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { JournalUploadCustody } from '../agent-session-journal/database/journal-legacy-custody'
import {
  isAgentSessionAttachmentPartFile,
  isAgentSessionAttachmentUploadId
} from './agent-session-attachment-references'
import { type AgentSessionAttachmentStore, removeQuietly } from './agent-session-attachment-store'

export const UNCLAIMED_ATTACHMENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const ABANDONED_PART_MAX_AGE_MS = 60 * 60 * 1000

type CustodyDecision = JournalUploadCustody | Promise<JournalUploadCustody>

export type AgentSessionAttachmentSweepFacts = {
  legacyCustodyKnown: () => boolean | Promise<boolean>
  endLegacyCustody: (unknown: boolean) => void | Promise<void>
  candidate: (uploadId: string, now: number, mark: boolean) => CustodyDecision
  resume: (uploadId: string) => CustodyDecision
  listBeingSwept: (stopped?: () => boolean) => string[] | Promise<string[]>
  finishSweep: (uploadId: string) => void | Promise<void>
  pruneClaims: (
    stopped: () => boolean,
    admitCustody?: () => Promise<boolean>
  ) => boolean | Promise<boolean>
  /** Item mail uploads have no durable item mail recipient to claim them. */
  retention?: {
    /** Null means a store that can retain uploads could not be read; keep every upload. */
    uploads: () => Promise<ReadonlySet<string> | null>
  }
  onUploadRemoved?: (uploadDir: string) => void
  onLegacyCustodyUnknown?: () => void
}

type AgentSessionAttachmentSweepResult = { removed: string[] }

/** Asks once whether the old store's claims can be read, and closes what it opened exactly once. */
function openLegacyCustody(facts: AgentSessionAttachmentSweepFacts, stopped: () => boolean) {
  let unknown = false
  let admitted = false
  let known: boolean | undefined
  let closing: Promise<void> | undefined
  return {
    admit: async (): Promise<boolean> => {
      if (known !== undefined) {
        return known
      }
      admitted = true
      known = await facts.legacyCustodyKnown()
      return known
    },
    reportUnknown: (): void => {
      unknown = true
      if (!stopped()) {
        facts.onLegacyCustodyUnknown?.()
      }
    },
    close: (): Promise<void> => {
      if (!admitted) {
        return Promise.resolve()
      }
      return (closing ??= Promise.resolve(facts.endLegacyCustody(unknown)))
    }
  }
}

/** The uploads other stores still hold, read once; null when one of them could not be read. */
function rememberRetainedUploads(facts: AgentSessionAttachmentSweepFacts) {
  let retained: ReadonlySet<string> | null | undefined
  return {
    isRead: (): boolean => retained !== undefined,
    read: async (): Promise<ReadonlySet<string> | null> => {
      if (retained === undefined) {
        try {
          retained = facts.retention ? await facts.retention.uploads() : new Set<string>()
        } catch {
          retained = null
        }
      }
      return retained
    }
  }
}

export async function sweepAgentSessionAttachments(
  store: AgentSessionAttachmentStore,
  facts: AgentSessionAttachmentSweepFacts,
  now = Date.now(),
  stopped: () => boolean = () => false,
  signal?: AbortSignal
): Promise<AgentSessionAttachmentSweepResult> {
  const removed: string[] = []
  if (stopped() || signal?.aborted) {
    return { removed }
  }
  const custody = openLegacyCustody(facts, stopped)
  const hold = () => {
    custody.reportUnknown()
    return { removed }
  }
  const stop = () => void custody.close()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const retention = rememberRetainedUploads(facts)
    const remove = async (uploadDir: string): Promise<void> => {
      await removeQuietly(uploadDir)
      facts.onUploadRemoved?.(uploadDir)
    }

    for (const uploadId of await facts.listBeingSwept(stopped)) {
      if (stopped()) {
        return { removed }
      }
      if (!isAgentSessionAttachmentUploadId(uploadId)) {
        continue
      }
      if (!(await custody.admit())) {
        return hold()
      }
      if (stopped()) {
        return { removed }
      }
      const kept = await retention.read()
      if (stopped()) {
        return { removed }
      }
      if (kept === null) {
        continue
      }
      if (kept.has(uploadId)) {
        await facts.finishSweep(uploadId)
        continue
      }
      const decision = await facts.resume(uploadId)
      if (decision === 'unknown') {
        return hold()
      }
      if (stopped()) {
        return { removed }
      }
      if (decision === 'protected') {
        await facts.finishSweep(uploadId)
        continue
      }
      if (store.isUploadInFlight(uploadId)) {
        continue
      }
      await remove(join(store.rootDir, uploadId))
      await facts.finishSweep(uploadId)
    }

    for (const dirname of await listDirectories(store.rootDir)) {
      if (stopped()) {
        return { removed }
      }
      const uploadId = dirname.toLowerCase()
      if (!isAgentSessionAttachmentUploadId(uploadId) || store.isUploadInFlight(uploadId)) {
        continue
      }
      const uploadDir = join(store.rootDir, dirname)
      const stored = (await readdir(uploadDir)).some(
        (entry) => !isAgentSessionAttachmentPartFile(entry)
      )
      const ageMs = now - (await modifiedAt(uploadDir))
      if (stopped()) {
        return { removed }
      }
      if (
        ageMs <= (stored ? UNCLAIMED_ATTACHMENT_MAX_AGE_MS : ABANDONED_PART_MAX_AGE_MS) ||
        store.isUploadInFlight(uploadId)
      ) {
        continue
      }
      if (!(await custody.admit())) {
        return hold()
      }
      if (stopped()) {
        return { removed }
      }
      if (stored && facts.retention) {
        if (!retention.isRead()) {
          const preflight = await facts.candidate(uploadId, now, false)
          if (preflight === 'unknown') {
            return hold()
          }
          if (stopped()) {
            return { removed }
          }
          if (preflight === 'protected' || store.isUploadInFlight(uploadId)) {
            continue
          }
        }
        const kept = await retention.read()
        if (stopped()) {
          return { removed }
        }
        if (kept === null || kept.has(uploadId)) {
          continue
        }
      }

      const decision = await facts.candidate(uploadId, now, stored)
      if (decision === 'unknown') {
        return hold()
      }
      if (stopped()) {
        return { removed }
      }
      if (decision === 'protected' || store.isUploadInFlight(uploadId)) {
        continue
      }
      await removeQuietly(uploadDir)
      if (stored) {
        await facts.finishSweep(uploadId)
      }
      facts.onUploadRemoved?.(uploadDir)
      removed.push(uploadDir)
    }
    if (!stopped() && !(await facts.pruneClaims(stopped, custody.admit))) {
      return hold()
    }
    return { removed }
  } finally {
    signal?.removeEventListener('abort', stop)
    await custody.close()
  }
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

/** Retry failed background sweeps without blocking host work; stop ends a running pass's removals. */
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
  const lifetime = new AbortController()
  const stopped = () => lifetime.signal.aborted
  const run = (): void => {
    if (running || stopped()) {
      return
    }
    running = true
    void sweepAgentSessionAttachments(store, facts, Date.now(), stopped, lifetime.signal)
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
      lifetime.abort()
      clearTimeout(initial)
      clearInterval(interval)
    }
  }
}
