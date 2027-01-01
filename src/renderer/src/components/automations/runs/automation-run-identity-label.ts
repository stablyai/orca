import type { Translate } from '@/i18n/use-translate'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { layoutLetterFromKeyEvent } from '#shared/keybindings/layout-letter'
import { formatAutomationDateTime } from '../automation-page-parts'

/** "Run #N"; records from before run numbers fall back to when they were scheduled. */
export function formatAutomationRunLabel(
  run: Pick<AutomationRun, 'runNumber' | 'scheduledFor'>,
  t: Translate,
  intlLocale?: string
): string {
  return typeof run.runNumber === 'number'
    ? t('auto.components.automations.runIdentity.runNumber', 'Run #{{number}}', {
        number: run.runNumber
      })
    : formatAutomationDateTime(run.scheduledFor, t, intlLocale)
}

/** How many of the newest runs the detail page's Recent runs rail lists. */
export const RECENT_RUN_LIMIT = 8

/** A loaded run the rail leaves out; an id not in `runs` is unknown, not hidden. */
export function isAutomationRunOutsideRecentRail(
  runs: readonly { id: string }[],
  runId: string
): boolean {
  return runs.findIndex((run) => run.id === runId) >= RECENT_RUN_LIMIT
}

/** History is newest first, so "newer" is the previous entry. */
export function getAutomationRunNeighbors<T extends { id: string }>(
  runs: readonly T[],
  runId: string
): { newer: T | null; older: T | null } {
  const index = runs.findIndex((run) => run.id === runId)
  if (index === -1) {
    return { newer: null, older: null }
  }
  return { newer: runs[index - 1] ?? null, older: runs[index + 1] ?? null }
}

/** K/J step through runs only when focus is not typing into or inside a menu or dialog. */
export function getAutomationRunStepKey(event: {
  key: string
  code?: string
  defaultPrevented?: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  target?: EventTarget | null
}): 'newer' | 'older' | null {
  const letter = layoutLetterFromKeyEvent(event)
  const step = letter === 'k' ? 'newer' : letter === 'j' ? 'older' : null
  if (
    !step ||
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return null
  }
  const target = event.target
  if (
    target instanceof Element &&
    ((target instanceof HTMLElement && target.isContentEditable) ||
      target.matches('input, textarea, select, [role="textbox"]') ||
      target.closest('[role="dialog"], [role="menu"], [role="listbox"]'))
  ) {
    return null
  }
  return step
}

/** Runs normally start within seconds of their slot; past this, start and slot are labeled. */
export const RUN_START_DRIFT_LABEL_MS = 60_000

/**
 * When a run actually launched, or null.
 * - `launchedAt` is the dispatch-start time, recorded only once the launch produced a terminal
 *   or session; it survives retention and later failures and is the evidence whenever present.
 * - Older records: dispatched and completed runs use their dispatch (or start) time; a failed
 *   terminal run uses `dispatchedAt` (set only at dispatch) or, with a pane, `startedAt`; a
 *   failed chat run needs a chat session, because the chat launcher stamps `dispatchedAt` even
 *   when it refuses or throws before starting anything.
 * - Skipped and missed runs never launched; their `startedAt` is an observation time.
 */
export function getAutomationRunLaunchedAt(
  run: Pick<
    AutomationRun,
    | 'status'
    | 'dispatchedAt'
    | 'startedAt'
    | 'chatSessionId'
    | 'terminalPaneKey'
    | 'sessionKind'
    | 'launchedAt'
  >
): number | null {
  if (run.status.startsWith('skipped')) {
    return null
  }
  if (run.launchedAt !== undefined) {
    return run.launchedAt
  }
  if (run.status === 'completed' || run.status === 'dispatched') {
    return run.dispatchedAt ?? run.startedAt
  }
  if (run.status !== 'dispatch_failed') {
    return null
  }
  if (run.sessionKind === 'chat') {
    return run.chatSessionId ? (run.dispatchedAt ?? run.startedAt) : null
  }
  return run.dispatchedAt ?? (run.terminalPaneKey ? run.startedAt : null)
}
