import { HardDrive } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '#shared/orchestration/hosts/host-resources-contract'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../../composition/status-bar-context-menu-policy'
import { openSpaceReclaim } from '@/lib/workspace-disk-space/space-reclaim-open-store'
import { useLowDiskHosts } from './use-low-disk-hosts'
import { useSpaceReclaimHosts } from './use-space-reclaim-hosts'

/** Shown only while a host's worktree disk is under 10 % or 10 GiB free; opens Space on it. */
export function LowDiskStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const lows = useLowDiskHosts()
  const hosts = useSpaceReclaimHosts()
  const first = lows[0]
  if (!first) {
    return null
  }
  const nameOf = (hostId: string): string =>
    hosts.find((host) => host.id === hostId)?.name ?? hostId
  const label = t('workspaceSpace.lowDisk.short', 'Low disk: {{host}} {{free}} free', {
    host: nameOf(first.hostId),
    free: formatMib(first.freeMib)
  })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          data-low-disk-segment=""
          className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-status-warning-text hover:bg-accent/70"
          aria-label={label}
          onClick={() => openSpaceReclaim(first.hostId)}
        >
          <HardDrive className="size-3" />
          <span className="text-[11px] font-medium tabular-nums">
            {lows.length > 1
              ? t('workspaceSpace.lowDisk.many', 'Low disk on {{count}} hosts', {
                  count: lows.length
                })
              : label}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="max-w-[260px]">
        {lows.map((low) => (
          <div key={low.hostId}>
            {low.totalMib
              ? t('workspaceSpace.lowDisk.detail', '{{host}}: {{free}} free of {{total}}', {
                  host: nameOf(low.hostId),
                  free: formatMib(low.freeMib),
                  total: formatMib(low.totalMib)
                })
              : t('workspaceSpace.lowDisk.detailNoTotal', '{{host}}: {{free}} free', {
                  host: nameOf(low.hostId),
                  free: formatMib(low.freeMib)
                })}
          </div>
        ))}
        <div className="mt-1 opacity-70">
          {t('workspaceSpace.lowDisk.hint', 'Click to see what can be freed.')}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
