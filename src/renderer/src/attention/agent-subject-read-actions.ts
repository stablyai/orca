import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type StructuredSubjectRead = {
  sessionId: string
  target: RuntimeClientTarget
  observedCursor: AgentJournalCursor
  observationKey: string
  /** Set when the user marked the row read; absent for an on-screen view. */
  intent?: 'explicit'
}
export type AgentSubjectRead = { subjectKey: string; structured?: StructuredSubjectRead }
/** `explicit`: the user marked the row read without viewing it (Activity, dashboard, a jump). */
export type AgentSubjectReadIntent = 'view' | 'explicit'

type AgentSubjectReadListener = (
  reads: readonly AgentSubjectRead[],
  readsBySubjectKey: ReadonlyMap<string, AgentSubjectRead>
) => void

type AgentSubjectReadCapture = (
  subjectKey: string,
  intent: AgentSubjectReadIntent
) => StructuredSubjectRead | null

let capture: AgentSubjectReadCapture | null = null
const listeners = new Set<AgentSubjectReadListener>()
const viewListeners = new Set<(read: StructuredSubjectRead) => void>()

/** The chat attention watcher answers for every open chat; one is mounted per window. */
export function provideAgentSubjectReadCapture(provided: AgentSubjectReadCapture): () => void {
  capture = provided
  return () => {
    if (capture === provided) {
      capture = null
    }
  }
}

export function captureAgentSubjectReads(
  subjectKeys: readonly string[],
  intent: AgentSubjectReadIntent = 'view'
): AgentSubjectRead[] {
  return subjectKeys.map((subjectKey) => {
    try {
      const structured = capture?.(subjectKey, intent)
      return { subjectKey, ...(structured ? { structured } : {}) }
    } catch (error) {
      console.warn('[agent-subject-read] could not capture accepted view', error)
      return { subjectKey }
    }
  })
}

export function emitAgentSubjectReads(
  subjectKeys: readonly string[],
  captured?: readonly AgentSubjectRead[],
  intent: AgentSubjectReadIntent = 'view'
): void {
  const reads =
    captured === undefined
      ? captureAgentSubjectReads(subjectKeys, intent)
      : captured.filter((read) => subjectKeys.includes(read.subjectKey))
  if (listeners.size === 0) {
    return
  }
  const readsBySubjectKey = new Map<string, AgentSubjectRead>()
  for (const read of reads) {
    const subjectKey = read.subjectKey
    if (!readsBySubjectKey.has(subjectKey)) {
      readsBySubjectKey.set(subjectKey, read)
    }
  }
  for (const listener of listeners) {
    try {
      listener(reads, readsBySubjectKey)
    } catch (error) {
      console.warn('[agent-subject-read] retirement failed', error)
    }
  }
}

export function subscribeAgentSubjectReads(listener: AgentSubjectReadListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyStructuredAttentionView(read: StructuredSubjectRead): void {
  for (const listener of viewListeners) {
    try {
      listener(read)
    } catch (error) {
      console.warn('[agent-subject-read] view evaluation failed', error)
    }
  }
}

export function subscribeStructuredAttentionViews(
  listener: (read: StructuredSubjectRead) => void
): () => void {
  viewListeners.add(listener)
  return () => {
    viewListeners.delete(listener)
  }
}

export function sameStructuredReadTarget(
  left: RuntimeClientTarget,
  right: RuntimeClientTarget
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'local' ||
      (right.kind === 'environment' && left.environmentId === right.environmentId))
  )
}
