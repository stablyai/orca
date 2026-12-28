import { notifyTerminalInputNotSent } from './terminal-input-not-sent-notice'

// Endpoint replacement can deliver only a command suffix to a fresh shell; quarantine that interrupted line, including its terminator. Key by tab because recovery destroys the original pane (#10065, STA-2373).

/** Absolute cap from arming. A safety valve only — input must never wedge,
 *  even if the terminator never arrives and the pane keeps receiving data. */
const QUARANTINE_MAX_MS = 5_000
/** Idle gap after the first dropped byte distinguishes an interrupted typing burst from a new command; reattach delay itself cannot release it. */
const QUARANTINE_IDLE_MS = 700

/** Drop CR/LF submit or Ctrl+C abandonment too; forwarding the terminator could submit the mangled line. */
const LINE_TERMINATORS = ['\r', '\n', '\x03']

type QuarantineEntry = {
  armedAt: number
  pending?: Set<string>
  restored?: Set<string>
  /** null until the first quarantined byte, so the idle gate cannot fire on the
   *  re-attach delay itself. */
  lastInputAt: number | null
}

const quarantineByTabId = new Map<string, QuarantineEntry>()

function containsLineTerminator(data: string): boolean {
  return LINE_TERMINATORS.some((terminator) => data.includes(terminator))
}

/** Arm only when write rejection may mean endpoint replacement; same-shell recovery has no mangled suffix to suppress. */
export function armTerminalInputQuarantine(
  tabId: string,
  now: number = Date.now(),
  pending?: Set<string>
): void {
  // Prune expired entries so tabs closed mid-quarantine do not retain them forever.
  for (const [otherTabId, entry] of quarantineByTabId) {
    if (now - entry.armedAt >= QUARANTINE_MAX_MS) {
      quarantineByTabId.delete(otherTabId)
    }
  }
  quarantineByTabId.set(tabId, { armedAt: now, lastInputAt: null, pending })
}

export function restoreQuarantinedShell(id: string): void {
  for (const [tabId, entry] of quarantineByTabId) {
    if (entry.lastInputAt !== null || !entry.pending?.delete(id)) {
      continue
    }
    if (entry.pending.size) {
      entry.restored ??= new Set()
      entry.restored.add(id)
    } else {
      quarantineByTabId.delete(tabId)
    }
  }
}

/**
 * True when `data` belongs to the interrupted line and must not reach the fresh
 * shell. Disarms on the line terminator, on an idle gap that proves the burst
 * ended, and on the absolute cap.
 */
export function shouldDropQuarantinedTerminalInput(
  tabId: string,
  data: string,
  ptyId?: string | null,
  now: number = Date.now()
): boolean {
  const entry = quarantineByTabId.get(tabId)
  if (!entry || (ptyId && entry.restored?.has(ptyId))) {
    return false
  }
  if (now - entry.armedAt >= QUARANTINE_MAX_MS) {
    quarantineByTabId.delete(tabId)
    return false
  }
  if (entry.lastInputAt !== null && now - entry.lastInputAt >= QUARANTINE_IDLE_MS) {
    quarantineByTabId.delete(tabId)
    return false
  }
  if (entry.lastInputAt === null) {
    // Why: dropping the user's typing silently is what made it look lost; say so once per line.
    notifyTerminalInputNotSent(tabId)
  }
  entry.lastInputAt = now
  if (containsLineTerminator(data)) {
    quarantineByTabId.delete(tabId)
  }
  return true
}

/** One pane's typing: when its terminal is replaced mid-line, the rest of that line is dropped too. */
export type InterruptedLineGuard = {
  onTerminalReplaced: (now?: number) => void
  /** Records what a person typed; true when it is the rest of an interrupted line. */
  shouldDropTyped: (data: string, now?: number) => boolean
}

export function createInterruptedLineGuard(): InterruptedLineGuard {
  // Null when the last typed data ended its line.
  let openLineTypedAt: number | null = null
  let dropping = false
  const isSameBurst = (now: number): boolean =>
    openLineTypedAt !== null && now - openLineTypedAt < QUARANTINE_IDLE_MS
  return {
    onTerminalReplaced(now = Date.now()) {
      dropping ||= isSameBurst(now)
    },
    shouldDropTyped(data, now = Date.now()) {
      // Why no absolute cap: the tail of a long line would run once it passed.
      const drop = dropping && isSameBurst(now)
      // Why the end only: a paste can hold line breaks and still leave its last line open.
      const endsLine = LINE_TERMINATORS.some((end) => data.endsWith(end))
      dropping = drop && !endsLine
      openLineTypedAt = endsLine ? null : now
      return drop
    }
  }
}
