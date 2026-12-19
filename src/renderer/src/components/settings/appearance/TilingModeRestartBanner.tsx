import { useState } from 'react'
import type React from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '../../ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'

export function TilingModeRestartBanner(): React.JSX.Element {
  const t = useTranslate()
  const [restarting, setRestarting] = useState(false)
  const mountedRef = useMountedRef()

  const restart = async (): Promise<void> => {
    if (restarting) {
      return
    }
    setRestarting(true)
    try {
      await window.api.app.restart()
    } catch {
      if (mountedRef.current) {
        setRestarting(false)
      }
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-medium text-status-warning-foreground">
          {t('auto.components.settings.TerminalWindowSection.c65bb9ce63', 'Restart required')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.appearance.tilingWindowMode.restartDescription',
            'Restart Quibo to apply the window frame change.'
          )}
        </p>
      </div>
      <Button
        size="sm"
        variant="default"
        className="shrink-0"
        disabled={restarting}
        onClick={() => void restart()}
      >
        <RotateCw className={`size-3 ${restarting ? 'animate-spin' : ''}`} />
        {restarting
          ? t('auto.components.settings.TerminalWindowSection.907131d741', 'Restarting…')
          : t('auto.components.settings.TerminalWindowSection.8abdab9f7c', 'Restart now')}
      </Button>
    </div>
  )
}
