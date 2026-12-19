import { AlertTriangle } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  SPACE_RECLAIM_IDLE_DAY_CHOICES,
  isLowDisk
} from '../../../../../../shared/workspace-disk-space/space-reclaim-classify'
import type { SpaceReclaimDisk } from '../../../../../../shared/workspace-disk-space/space-reclaim-types'

export type SpaceReclaimHostOption = { id: ExecutionHostId; name: string }

const MIB = 1024 * 1024

export function SpaceReclaimDiskLine({
  disk
}: {
  disk: SpaceReclaimDisk | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!disk) {
    return null
  }
  const low = isLowDisk(disk.freeBytes / MIB, disk.totalBytes / MIB)
  const used = disk.totalBytes > 0 ? 1 - disk.freeBytes / disk.totalBytes : 0
  return (
    <div className="flex flex-col gap-1" data-space-reclaim-disk="">
      <div className="flex items-center gap-1.5 text-xs">
        {low ? <AlertTriangle className="size-3.5 text-status-warning" aria-hidden /> : null}
        <span className={low ? 'font-medium text-foreground' : 'text-muted-foreground'}>
          {t('workspaceSpace.reclaim.diskFree', '{{free}} free of {{total}}', {
            free: formatBytes(disk.freeBytes),
            total: formatBytes(disk.totalBytes)
          })}
        </span>
        {low ? (
          <span className="text-status-warning-text">
            {t('workspaceSpace.reclaim.diskLow', 'Low on space')}
          </span>
        ) : null}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div
          className={low ? 'h-full bg-status-warning' : 'h-full bg-primary/60'}
          style={{ width: `${Math.round(used * 100)}%` }}
        />
      </div>
    </div>
  )
}

/** Host and idle-window pickers above the reclaim list. */
export function SpaceReclaimHostHeader({
  hostId,
  hosts,
  idleDays,
  onHostChange,
  onIdleDaysChange
}: {
  hostId: ExecutionHostId
  hosts: readonly SpaceReclaimHostOption[]
  idleDays: number
  onHostChange: (hostId: ExecutionHostId) => void
  onIdleDaysChange: (days: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <HostCombobox
        value={hostId}
        options={hosts.map((host) => ({ id: host.id, label: host.name }))}
        onChange={(id) => {
          const picked = hosts.find((host) => host.id === id)
          if (picked) {
            onHostChange(picked.id)
          }
        }}
        searchFrom={8}
        size="sm"
        className="min-w-40"
        ariaLabel={t('workspaceSpace.reclaim.host', 'Host')}
      />
      <Select value={String(idleDays)} onValueChange={(value) => onIdleDaysChange(Number(value))}>
        <SelectTrigger size="sm" aria-label={t('workspaceSpace.reclaim.idleAfter', 'Idle after')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SPACE_RECLAIM_IDLE_DAY_CHOICES.map((days) => (
            <SelectItem key={days} value={String(days)}>
              {t('workspaceSpace.reclaim.idleDays', 'Idle {{count}} days', {
                count: days,
                defaultValue_one: 'Idle {{count}} day'
              })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
