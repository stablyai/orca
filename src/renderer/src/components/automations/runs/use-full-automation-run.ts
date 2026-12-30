import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { automationActionAvailability } from '../hosts/automation-captured-owner'
import { readFullAutomationRun } from '../hosts/automation-scoped-list-client'
import type { SelectedAutomationRunHistoryOutcome } from './use-selected-automation-run-history'
import { useTranslate } from '../../../i18n/use-translate'

export type FullAutomationRun = {
  run: AutomationRun
  /** The full read failed; `run` is still the preview. */
  failed: boolean
  retry: () => void
}

// The full read only restores output; later row updates (usage, error) still come from history.
function withFullOutput(run: AutomationRun, full: AutomationRun | null): AutomationRun {
  if (!full) {
    return run
  }
  return { ...run, outputSnapshot: full.outputSnapshot, usage: run.usage ?? full.usage }
}

/** Fenced history lists previews, so Details reads the full row through the same owner; legacy rows were never cut. */
export function useFullAutomationRun(
  run: AutomationRun,
  history: SelectedAutomationRunHistoryOutcome
): FullAutomationRun {
  const t = useTranslate()
  const captured = history.capturedOwner
  const availability = captured ? automationActionAvailability(captured, 'history', t) : null
  const authority =
    availability?.kind === 'owned'
      ? availability.owner.authority
      : availability?.kind === 'orphan-fenced'
        ? (captured?.authority ?? history.authority)
        : null
  const expectedOwner =
    availability?.kind === 'owned' || availability?.kind === 'orphan-fenced'
      ? availability.precondition
      : null
  // Only cut previews re-read; a new status or capture re-reads, and another owner never answers.
  const key =
    authority && expectedOwner && run.outputSnapshot?.truncated
      ? JSON.stringify([
          authority,
          expectedOwner,
          run.id,
          run.status,
          run.outputSnapshot?.capturedAt
        ])
      : null
  const latest = useRef({ authority, expectedOwner })
  useLayoutEffect(() => {
    latest.current = { authority, expectedOwner }
  })
  const [full, setFull] = useState<{ key: string; run: AutomationRun } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const loaded = full?.key === key
  const fullRun = loaded ? full.run : null
  const shown = useMemo(() => withFullOutput(run, fullRun), [run, fullRun])
  // A failed read keeps the preview, marked truncated; Retry or the next history read of the row retries.
  useEffect(() => {
    const { authority, expectedOwner } = latest.current
    if (!key || loaded || !authority || !expectedOwner) {
      return
    }
    let current = true
    readFullAutomationRun(authority, expectedOwner, run).then(
      (row) => {
        if (current && row) {
          setFull({ key, run: row })
        }
      },
      () => {
        if (current) {
          setFailedKey(key)
        }
      }
    )
    return () => {
      current = false
    }
  }, [key, loaded, run, attempt])
  return {
    run: shown,
    failed: !loaded && key !== null && failedKey === key,
    retry: () => {
      setFailedKey(null)
      setAttempt((value) => value + 1)
    }
  }
}
