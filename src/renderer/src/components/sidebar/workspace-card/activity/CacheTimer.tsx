import { useCallback } from 'react'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { cn } from '@/lib/class-names'
import { Timer } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useShallow } from '@/store/shallow'
import { usePromptCacheCountdownNow } from './prompt-cache-countdown-clock'
import {
  getChatPromptCacheStartedAt,
  getMostUrgentChatPromptCacheStartedAt,
  getMostUrgentPromptCacheStartedAt,
  getPromptCacheCountdownForPane,
  type PromptCacheCountdownSelection
} from './prompt-cache-timer-selection'
import { useTranslate } from '@/i18n/use-translate'

const selectTimerTtlMs = (settings: AppState['settings']): number =>
  settings?.promptCacheTimerEnabled ? (settings.promptCacheTtlMs ?? 0) : 0

/** Resolve the soonest-expiring Claude cache once for both row visibility and countdown rendering. */
export function usePromptCacheCountdownStartedAt(worktreeId: string, active = true): number | null {
  const enabled = useAppStoreKeyWhen(active, 'settings', selectTimerTtlMs, 0) > 0
  const terminalStartedAt = useAppStoreFieldsWhen(
    enabled,
    [SEAM_TAB_MAP_FIELDS[0], 'cacheTimerByKey'],
    ({ tabsByWorktree, cacheTimerByKey }) =>
      getMostUrgentPromptCacheStartedAt(tabsByWorktree[worktreeId], cacheTimerByKey),
    null
  )
  const chatStartedAt = useMostUrgentChatPromptCacheStartedAt(enabled ? worktreeId : null)
  return terminalStartedAt !== null && chatStartedAt !== null
    ? Math.min(terminalStartedAt, chatStartedAt)
    : (terminalStartedAt ?? chatStartedAt)
}

/** Wakes only when this workspace's own agent rows change, not on every status write. */
function useMostUrgentChatPromptCacheStartedAt(worktreeId: string | null): number | null {
  const store = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) =>
      worktreeId === null
        ? () => {}
        : store
            .getState()
            .agentStatusByPaneKey.projection.subscribe(`list\0${worktreeId}`, listener),
    [store, worktreeId]
  )
  const read = useCallback(
    () =>
      worktreeId === null
        ? null
        : getMostUrgentChatPromptCacheStartedAt(
            store.getState().agentStatusByPaneKey.projection.list(worktreeId)
          ),
    [store, worktreeId]
  )
  return useAppViewExternalStore(subscribe, read)
}

export function usePromptCacheCountdownForPane(
  paneKey: string,
  active = true
): PromptCacheCountdownSelection | null {
  const ttlMs = useAppStoreKeyWhen(active, 'settings', selectTimerTtlMs, 0)
  const terminal = useAppStoreKeyWhen(
    ttlMs > 0,
    'cacheTimerByKey',
    useShallow((cacheTimerByKey) =>
      getPromptCacheCountdownForPane(paneKey, cacheTimerByKey, ttlMs)
    ),
    null
  )
  const chatStartedAt = useAgentStatusSelector(
    ttlMs > 0 ? paneKey : null,
    getChatPromptCacheStartedAt
  )
  return chatStartedAt === null ? terminal : { startedAt: chatStartedAt, ttlMs }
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
