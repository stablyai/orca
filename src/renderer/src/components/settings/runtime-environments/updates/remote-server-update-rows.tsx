import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import {
  isRemoteServerBatchUpdatable,
  type RemoteServerUpdateEntry
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RemoteServerUpdateStatus } from './RemoteServerUpdateStatus'
import {
  getRemoteServerEntryHelp as entryHelp,
  getRemoteServerVersionDescription as versionDescription
} from './remote-server-update-entry-copy'

/** An offline error is the raw socket error plus network tips; one plain line leads, the raw text is collapsed. */
function OfflineServerHelp({ details }: { details: string | null }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1.5 text-xs text-muted-foreground">
      <p className="break-words">
        {t(
          'auto.components.settings.RemoteServerUpdateDialog.offlineHelp',
          'Quibo couldn’t reach this server.'
        )}
        {details ? (
          <>
            {' '}
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              {open
                ? t('auto.components.settings.RemoteServerUpdateDialog.hideDetails', 'Hide details')
                : t(
                    'auto.components.settings.RemoteServerUpdateDialog.showDetails',
                    'Show details'
                  )}
            </Button>
          </>
        ) : null}
      </p>
      {details && open ? (
        <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 font-mono text-2xs scrollbar-sleek">
          {details}
        </pre>
      ) : null}
    </div>
  )
}

export function ServerUpdateRow({
  entry,
  disabled,
  onUpdate
}: {
  entry: RemoteServerUpdateEntry
  disabled: boolean
  onUpdate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const canUpdate = entry.phase === 'available' || entry.phase === 'failed'
  const help = entryHelp(entry, t)
  return (
    <div className="space-y-2 px-3 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{entry.name}</span>
            <RemoteServerUpdateStatus entry={entry} compact />
          </div>
          <p className="text-xs text-muted-foreground">{versionDescription(entry, t)}</p>
        </div>
        {canUpdate ? (
          <Button type="button" variant="outline" size="xs" onClick={onUpdate} disabled={disabled}>
            {entry.phase === 'failed'
              ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
              : entry.updateAnyway
                ? t('auto.components.settings.managedServers.row.updateAnyway', 'Update anyway')
                : t('auto.components.settings.RemoteServerUpdateDialog.update', 'Update server')}
          </Button>
        ) : null}
      </div>
      {entry.phase === 'downloading' && entry.progress !== null ? (
        <Progress
          value={entry.progress}
          aria-label={t(
            'auto.components.settings.RemoteServerUpdateDialog.downloadProgress',
            '{{value0}} download progress',
            { value0: entry.name }
          )}
        />
      ) : null}
      {entry.phase === 'offline' ? (
        <OfflineServerHelp details={entry.error} />
      ) : help ? (
        <p
          className={
            entry.phase === 'failed'
              ? 'text-xs break-words text-destructive'
              : 'text-xs break-words text-muted-foreground'
          }
        >
          {help}
        </p>
      ) : null}
    </div>
  )
}

// Held rows count toward the restart warning but not Update all; both hide when nothing is
// batch-updatable. Update all also needs more than one offered row, as a lone row has its own button.
export function getRemoteServerBatchState(entries: readonly RemoteServerUpdateEntry[]): {
  eligible: RemoteServerUpdateEntry[]
  liveTabCount: number
  liveLeafCount: number
  showUpdateAll: boolean
  showRestartWarning: boolean
} {
  const offered = entries.filter((entry) => entry.phase === 'available' || entry.phase === 'failed')
  const eligible = offered.filter(isRemoteServerBatchUpdatable)
  const liveTabCount = offered.reduce((total, entry) => total + entry.liveTabCount, 0)
  const liveLeafCount = offered.reduce((total, entry) => total + entry.liveLeafCount, 0)
  return {
    eligible,
    liveTabCount,
    liveLeafCount,
    showUpdateAll: offered.length > 1 && eligible.length > 0,
    showRestartWarning: eligible.length > 0 && (liveTabCount > 0 || liveLeafCount > 0)
  }
}

export function RemoteServerRestartWarning({
  liveTabCount,
  liveLeafCount
}: {
  liveTabCount: number
  liveLeafCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const liveTabLabel =
    liveTabCount === 1
      ? t('auto.components.settings.RemoteServerUpdateDialog.liveTabOne', '1 live tab')
      : t('auto.components.settings.RemoteServerUpdateDialog.liveTabs', '{{value0}} live tabs', {
          value0: liveTabCount
        })
  const liveLeafLabel =
    liveLeafCount === 1
      ? t('auto.components.settings.RemoteServerUpdateDialog.livePaneOne', '1 live pane')
      : t('auto.components.settings.RemoteServerUpdateDialog.livePanes', '{{value0}} live panes', {
          value0: liveLeafCount
        })

  return (
    <div className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p>
        {t(
          'auto.components.settings.RemoteServerUpdateDialog.restartWarning',
          'Updating restarts these servers. {{value0}} and {{value1}} may briefly disconnect.',
          { value0: liveTabLabel, value1: liveLeafLabel }
        )}
      </p>
    </div>
  )
}
