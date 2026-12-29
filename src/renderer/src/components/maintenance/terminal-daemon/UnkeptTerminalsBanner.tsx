// @protected-copy
import { useCallback, useEffect, useState } from 'react'
import { RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { DaemonActionDialog, useDaemonActions } from '../../shared/useDaemonActions'
import {
  notifyDaemonSessionInventoryInvalidated,
  subscribeDaemonSessionInventoryInvalidated
} from '../../shared/daemon-session-inventory-invalidation'
import { TerminalDaemonBannerFrame } from './TerminalDaemonBannerFrame'

const POLL_INTERVAL_MS = 60_000

// Outlives a sidebar remount, but not the app: the next launch may lose terminals again.
let dismissedThisRun = false

export function UnkeptTerminalsBanner(): React.JSX.Element | null {
  const t = useTranslate()
  const [unkept, setUnkept] = useState(false)
  const [dismissed, setDismissed] = useState(dismissedThisRun)

  const refresh = useCallback(async () => {
    const read = window.api?.pty?.management?.unkeptTerminals
    if (!read) {
      return
    }
    try {
      setUnkept((await read()).unkept)
    } catch {
      // Keep the last answer; the next poll retries.
    }
  }, [])

  useEffect(() => {
    const run = (): void => void refresh()
    window.addEventListener('focus', run)
    const unsubscribe = subscribeDaemonSessionInventoryInvalidated(run)
    const stopInterval = installWindowVisibilityInterval({ run, intervalMs: POLL_INTERVAL_MS })
    return () => {
      window.removeEventListener('focus', run)
      unsubscribe()
      stopInterval()
    }
  }, [refresh])

  const daemonActions = useDaemonActions({
    onRestartSettled: notifyDaemonSessionInventoryInvalidated
  })

  // An open dialog must outlive the warning it came from.
  if ((!unkept || dismissed) && daemonActions.pending === null) {
    return null
  }

  return (
    <TerminalDaemonBannerFrame
      title={t('terminal.unkeptTerminalsBanner.title', 'New terminals end when Orca quits')}
      body={t(
        'terminal.unkeptTerminalsBanner.body',
        'The terminal service on this computer can’t keep them running. Restart it to fix this. Restarting also ends your open terminals and agents.'
      )}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={daemonActions.isBusy}
            onClick={() => daemonActions.setPending('restart')}
          >
            <RotateCw aria-hidden="true" />
            {t('terminal.unkeptTerminalsBanner.restart', 'Restart service')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              dismissedThisRun = true
              setDismissed(true)
            }}
          >
            <X aria-hidden="true" />
            {t('terminal.unkeptTerminalsBanner.dismiss', 'Dismiss')}
          </Button>
        </>
      }
    >
      <DaemonActionDialog api={daemonActions} />
    </TerminalDaemonBannerFrame>
  )
}
