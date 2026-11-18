import { Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { RuntimePortsEmptyText } from '../runtime-ports-empty-text'

/** The panel's empty state when nothing listens: a remote host (Orca Cloud) explains forwarding. */
export function PortsCenteredEmpty({ runtime }: { runtime: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center justify-center flex-1 px-4 text-center text-muted-foreground">
      <Server size={32} className="mb-3 opacity-50" />
      <p className="text-sm">
        {runtime ? (
          <RuntimePortsEmptyText />
        ) : (
          t('auto.components.right.sidebar.PortsPanel.a2a9fc6899', 'No local ports detected')
        )}
      </p>
    </div>
  )
}
