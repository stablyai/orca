import type { JSX } from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function EditorLoadingFallback(): JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
      {t('auto.components.editor.EditorPanelShell.e2c4dec350', 'Loading editor...')}
    </div>
  )
}
