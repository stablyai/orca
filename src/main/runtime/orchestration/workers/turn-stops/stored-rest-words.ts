import type { AgentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { redactFailure } from './worker-turn-stop-wording'

export type WorkerBackgroundWaitRecord = AgentBackgroundWait & {
  paneKey?: string
  chat?: true
  fallbackPending?: true
  /** Original wait start preserved across check-in turns so the 2nd deadline recognizes the same wait. */
  originSince?: number
  /** Explicit timeout in ms declared by the background command, when available. */
  timeoutMs?: number
}

export type RecordedBackgroundWait = {
  since: number
  originSince?: number
  timeoutMs?: number
  paneKey?: string
  chat?: true
  fallbackPending?: true
  commands?: string[]
}

export function parseRecordedBackgroundWait(reportJson: string): RecordedBackgroundWait | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only observeWorker writes this column; every field is checked below.
    const rest = JSON.parse(reportJson) as {
      reason?: unknown
      backgroundWait?: Partial<WorkerBackgroundWaitRecord>
    } | null
    const wait = rest?.reason === 'background-wait' ? rest.backgroundWait : undefined
    if (typeof wait?.since !== 'number') {
      return null
    }
    const commands = Array.isArray(wait.commands)
      ? wait.commands.filter((command): command is string => typeof command === 'string')
      : undefined
    const timeoutMs =
      typeof wait.timeoutMs === 'number' && Number.isFinite(wait.timeoutMs) && wait.timeoutMs > 0
        ? wait.timeoutMs
        : undefined
    return {
      since: wait.since,
      ...(typeof wait.originSince === 'number' ? { originSince: wait.originSince } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(typeof wait.paneKey === 'string' ? { paneKey: wait.paneKey } : {}),
      ...(wait.chat === true ? { chat: true as const } : {}),
      ...(wait.fallbackPending === true ? { fallbackPending: true as const } : {}),
      ...(commands?.length ? { commands } : {})
    }
  } catch {
    return null
  }
}

export const STORED_OUTPUT_MAX_CHARS = 2_000

/** Shown for stored words that cannot be shown safely after an older build cut them before redacting. */
export const RESTORED_OUTPUT_OMITTED =
  '[Omitted: Orca stored these words cut short before redacting them.]'

/** Stores trailing words for an undecided rest; background waits keep a whole-redacted copy so a
 *  restart never clips the prefix off a credential before redaction runs. */
export function storedWords(
  report: { reason: string; lastOutput?: string },
  withQuietWaitWords: boolean
): { lastOutput: string; quietWaitWords?: string } | null {
  if (report.lastOutput === undefined) {
    return null
  }
  const cut = (words: string) => words.trimEnd().slice(-STORED_OUTPUT_MAX_CHARS)
  return {
    lastOutput: cut(report.lastOutput),
    ...(withQuietWaitWords && report.reason === 'background-wait'
      ? { quietWaitWords: cut(redactFailure(report.lastOutput)) }
      : {})
  }
}

/** Restores stored words safely: prefers the pre-redacted copy, and omits older copies cut at the limit. */
export function restoredWords(lastOutput: unknown, redacted: unknown): string | undefined {
  if (typeof redacted === 'string') {
    return redacted
  }
  if (typeof lastOutput !== 'string') {
    return undefined
  }
  return lastOutput.length >= STORED_OUTPUT_MAX_CHARS ? RESTORED_OUTPUT_OMITTED : lastOutput
}
