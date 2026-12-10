import { ArchiveRestore, ArrowDownToLine, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { PerforceWorkspaceInfo } from '../../../../../shared/perforce/perforce-types'
import { useTranslate } from '@/i18n/use-translate'

export function PerforcePanelHeader({
  info,
  busy,
  onRefresh,
  onSync,
  onUnshelve
}: {
  info: PerforceWorkspaceInfo
  busy: boolean
  onRefresh: () => void
  onSync: () => void
  onUnshelve: () => void
}) {
  const t = useTranslate()
  const synced = info.haveChange
    ? t('perforce.ui.syncedTo', 'synced to @{{change}}', { change: info.haveChange })
    : null
  const subtitle = [info.stream, synced].filter(Boolean).join(' · ')
  return (
    <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium" title={info.root}>
          {info.client}
        </div>
        <div className="truncate text-xs text-muted-foreground">{subtitle || info.port}</div>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        title={t('perforce.ui.unshelveAChangelist', 'Unshelve a changelist…')}
        disabled={busy}
        onClick={onUnshelve}
      >
        <ArchiveRestore />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title={t('perforce.ui.refresh', 'Refresh')}
        disabled={busy}
        onClick={onRefresh}
      >
        <RefreshCw />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title={t('perforce.ui.getLatestRevisionsP4Sync', 'Get latest revisions (p4 sync)')}
        disabled={busy}
        onClick={onSync}
      >
        <ArrowDownToLine />
      </Button>
    </div>
  )
}
