import { useCallback } from 'react'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { Timer } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { usePromptCacheRemainingMs } from './prompt-cache-countdown-clock'
import {
  getMostUrgentPromptCacheExpiresAt,
  getRowPromptCacheStartedAt
} from './prompt-cache-timer-selection'
import { useTranslate } from '@/i18n/use-translate'

const selectTimerTtlMs = (settings: AppState['settings']): number =>
  settings?.promptCacheTimerEnabled ? (settings.promptCacheTtlMs ?? 0) : 0

/** Wakes only when this workspace's own agent rows or a title timer change, not on every status write. */
function subscribeWorktreePromptCache(
  store: AppStateView,
  worktreeId: string,
  listener: () => void
): () => void {
  const releaseRows = store
    .getState()
    .agentStatusByPaneKey.projection.subscribe(`list\0${worktreeId}`, listener)
  const releaseTitleTimers = subscribeAppStoreKeys(['cacheTimerByKey'], listener)
  return () => {
    releaseRows()
    releaseTitleTimers()
  }
}

/** Resolve the soonest-expiring Claude cache once for both row visibility and countdown rendering. */
export function usePromptCacheCountdownExpiresAt(worktreeId: string, active = true): number | null {
  const settingTtlMs = useAppStoreKeyWhen(active, 'settings', selectTimerTtlMs, 0)
  const enabled = settingTtlMs > 0
  const store = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? subscribeWorktreePromptCache(store, worktreeId, listener) : () => {},
    [store, worktreeId, enabled]
  )
  const read = useCallback(() => {
    if (!enabled) {
      return null
    }
    const { agentStatusByPaneKey, cacheTimerByKey } = store.getState()
    return getMostUrgentPromptCacheExpiresAt(
      agentStatusByPaneKey.projection.list(worktreeId),
      cacheTimerByKey,
      settingTtlMs
    )
  }, [store, worktreeId, enabled, settingTtlMs])
  return useAppViewExternalStore(subscribe, read)
}

export function usePromptCacheCountdownForPane(paneKey: string, active = true): number | null {
  const ttlMs = useAppStoreKeyWhen(active, 'settings', selectTimerTtlMs, 0)
  const titleStartedAt = useAppStoreKeyWhen(
    ttlMs > 0,
    'cacheTimerByKey',
    (cacheTimerByKey) => cacheTimerByKey[paneKey] ?? null,
    null
  )
  const rowStartedAt = useAgentStatusSelector(
    ttlMs > 0 ? paneKey : null,
    getRowPromptCacheStartedAt
  )
  const rowTtlMs = useAgentStatusSelector(
    ttlMs > 0 ? paneKey : null,
    (entry) => entry?.promptCacheTtlMs
  )
  const startedAt = rowStartedAt === undefined ? titleStartedAt : rowStartedAt
  return startedAt === null ? null : startedAt + (rowTtlMs ?? ttlMs)
}

/** Expose cache expiry so users can resume before uncached conversation input increases cost. */
export default function CacheTimer({ expiresAt }: { expiresAt: number }): React.JSX.Element {
  const t = useTranslate()
  const remainingMs = usePromptCacheRemainingMs(expiresAt)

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
