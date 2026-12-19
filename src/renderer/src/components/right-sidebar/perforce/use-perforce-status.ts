import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { beginPerforceOpenedRead, publishPerforceOpenedFiles } from './perforce-opened-files'
import type {
  PerforceOperationResult,
  PerforceStatusResult
} from '../../../../../shared/perforce/perforce-types'
import { translate } from '@/i18n/i18n'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  perforceWorkspaceKey,
  runPerforceOperation,
  type PerforceWorkspaceTarget
} from '../../../runtime/runtime-perforce-client'

export function usePerforceStatus(target: PerforceWorkspaceTarget, refreshIntervalSeconds: number) {
  const [status, setStatus] = useState<PerforceStatusResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const requestId = useRef(0)
  const mutationsInFlight = useRef(0)
  const waitingForScan = useRef<string | null>(null)
  const latestRefresh = useRef<() => Promise<void>>(async () => undefined)

  const refresh = useCallback(async (): Promise<void> => {
    const id = ++requestId.current
    const ticket = beginPerforceOpenedRead(target)
    try {
      const next = await runPerforceOperation(target, 'status', {})
      if (id === requestId.current) {
        setStatus(next)
        publishPerforceOpenedFiles(target, next.entries, ticket)
        setError(null)
      }
      const key = perforceWorkspaceKey(target)
      if (next.unopenedPending && waitingForScan.current !== key) {
        // Why: opened files show at once; the slow first unopened scan fills in when it finishes.
        waitingForScan.current = key
        await runPerforceOperation(target, 'status', { waitForUnopened: true }).catch(
          () => undefined
        )
        if (waitingForScan.current === key) {
          waitingForScan.current = null
        }
        void latestRefresh.current()
      }
    } catch (caught) {
      if (id === requestId.current) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    }
  }, [target])

  useEffect(() => {
    latestRefresh.current = refresh
  }, [refresh])

  useEffect(() => {
    if (refreshIntervalSeconds <= 0) {
      void refresh()
      return
    }
    // Why: a hidden window shows no status; the poll resumes, with a refresh, when it shows.
    return installWindowVisibilityInterval({
      run: () => void refresh(),
      intervalMs: refreshIntervalSeconds * 1000
    })
  }, [refresh, refreshIntervalSeconds])

  /** Runs a p4 mutation, surfaces failures as a toast, and refreshes afterwards. */
  const run = useCallback(
    async (operation: () => Promise<PerforceOperationResult>, successMessage?: string) => {
      // Why a count: a file-menu action can start while another runs; the first to finish must not clear busy.
      mutationsInFlight.current += 1
      setBusy(true)
      const succeeded = await runPerforceMutation(operation, successMessage)
      mutationsInFlight.current -= 1
      setBusy(mutationsInFlight.current > 0)
      void refresh()
      return succeeded
    },
    [refresh]
  )

  return { status, error, busy, refresh, run }
}

/** Runs a p4 mutation and toasts its failure, or its success when `successMessage` is set; never throws. */
async function runPerforceMutation(
  operation: () => Promise<PerforceOperationResult>,
  successMessage?: string
): Promise<boolean> {
  try {
    const result = await operation()
    if (!result.success) {
      toast.error(
        result.error ?? translate('perforce.ui.perforceCommandFailed', 'Perforce command failed')
      )
    } else if (successMessage) {
      toast.success(successMessage, result.output ? { description: result.output } : undefined)
    }
    return result.success
  } catch (caught) {
    toast.error(caught instanceof Error ? caught.message : String(caught))
    return false
  }
}
