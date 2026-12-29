import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openTerminalManageSessions } from '../../settings/terminal/session-management/open-terminal-manage-sessions'
import { TerminalDaemonBannerFrame } from './TerminalDaemonBannerFrame'

const POLL_INTERVAL_MS = 30_000

export function StalledTerminalDaemonBanner(): React.JSX.Element | null {
  const t = useTranslate()
  const [stalled, setStalled] = useState(false)

  useEffect(() => {
    const read = window.api?.pty?.management?.asyncIoHealth
    if (!read) {
      return
    }
    let disposed = false
    let inFlight = false
    const refresh = async (): Promise<void> => {
      if (disposed || inFlight || document.visibilityState === 'hidden') {
        return
      }
      inFlight = true
      try {
        const health = await read()
        if (!disposed && (health.state === 'healthy' || health.state === 'stalled')) {
          setStalled(health.state === 'stalled')
        }
      } catch {
        // Loss of contact cannot prove that asynchronous work is stalled.
      } finally {
        inFlight = false
      }
    }
    const onVisible = (): void => void refresh()
    void refresh()
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(onVisible, POLL_INTERVAL_MS)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (!stalled) {
    return null
  }
  return (
    <TerminalDaemonBannerFrame
      title={t('terminal.stalledDaemonBanner.title', 'Terminal service may need a restart')}
      body={t(
        'terminal.stalledDaemonBanner.body',
        'Background work on this computer is stalled. Typing and new terminals may not work. Restarting the terminal service ends its running terminals and commands.'
      )}
      actions={
        <Button type="button" variant="outline" size="xs" onClick={openTerminalManageSessions}>
          {t('terminal.stalledDaemonBanner.review', 'Review restart options')}
        </Button>
      }
    />
  )
}
