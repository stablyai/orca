import { useAppStoreKeys2When, useAppStoreKeys3When } from '@/store/use-app-store-keys'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { cn } from '@/lib/class-names'
import { Timer } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { shallow } from '@/store/shallow'
import { usePromptCacheCountdownNow } from './prompt-cache-countdown-clock'
import {
  getMostUrgentPromptCacheStartedAt,
  getPromptCacheCountdownForPane,
  type PromptCacheCountdownSelection
} from './prompt-cache-timer-selection'
import { useTranslate } from '@/i18n/use-translate'

/** Resolve the soonest-expiring Claude cache once for both row visibility and countdown rendering. */
export function usePromptCacheCountdownStartedAt(worktreeId: string, active = true): number | null {
  return useAppStoreKeys3When(
    active,
    'settings',
    SEAM_TAB_MAP_FIELDS[0],
    'cacheTimerByKey',
    (settings, tabsByWorktree, cacheTimerByKey) => {
      const enabled = settings?.promptCacheTimerEnabled ?? false
      const ttlMs = settings?.promptCacheTtlMs ?? 0
      if (!enabled || ttlMs <= 0) {
        return null
      }
      return getMostUrgentPromptCacheStartedAt(tabsByWorktree[worktreeId], cacheTimerByKey)
    },
    null
  )
}

export function usePromptCacheCountdownForPane(
  paneKey: string,
  active = true
): PromptCacheCountdownSelection | null {
  return useAppStoreKeys2When(
    active,
    'settings',
    'cacheTimerByKey',
    (settings, cacheTimerByKey) => {
      if (!(settings?.promptCacheTimerEnabled ?? false)) {
        return null
      }
      return getPromptCacheCountdownForPane(
        paneKey,
        cacheTimerByKey,
        settings?.promptCacheTtlMs ?? 0
      )
    },
    null,
    shallow
  )
}

/** Expose cache expiry so users can resume before uncached conversation input increases cost. */
export default function CacheTimer({
  startedAt,
  ttlMs
}: {
  startedAt: number
  ttlMs: number
}): React.JSX.Element {
  const t = useTranslate()
  const now = usePromptCacheCountdownNow(true)
  const remainingMs = Math.max(0, ttlMs - (now - startedAt))

  const totalSeconds = Math.ceil(remainingMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const label = `${minutes}:${seconds.toString().padStart(2, '0')}`

  const expired = remainingMs === 0
  const warning = !expired && remainingMs <= 60_000

  const tooltipText = expired
    ? t(
        'auto.components.sidebar.CacheTimer.expiredTooltip',
        'The next message will re-send the full context as uncached tokens'
      )
    : t('auto.components.sidebar.CacheTimer.expiresIn', 'Prompt cache expires in {{time}}', {
        time: label
      })

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(
            'inline-flex items-center gap-1 text-[10px] font-mono tabular-nums select-none leading-none',
            expired
              ? 'text-destructive'
              : warning
                ? 'text-status-warning-text'
                : 'text-muted-foreground'
          )}
        >
          <Timer className="size-2.5" />
          {!expired && <span>{label}</span>}
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <span>{tooltipText}</span>
      </TooltipContent>
    </Tooltip>
  )
}
