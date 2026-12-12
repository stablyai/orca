import { TriangleAlert } from 'lucide-react'
import React, { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import {
  EMPTY_CODEX_RESTART_STATUS_SUMMARY,
  summarizeCodexRestartStatus,
  type CodexRestartStatusSummary
} from '../accounts/codex-restart-status-summary'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

function createCodexRestartStatusSelector() {
  let prevNotices: AppState['codexRestartNoticeByPtyId'] | undefined
  let prevTabs: AppState['tabsByWorktree'] | undefined
  let prevPtys: AppState['ptyIdsByTabId'] | undefined
  let prevResult: CodexRestartStatusSummary | undefined
  return (state: AppState): CodexRestartStatusSummary => {
    const notices = state.codexRestartNoticeByPtyId
    if (prevNotices === notices && prevTabs === undefined && prevResult) {
      return prevResult
    }
    // Short-circuit before reading hot terminal maps when no restart notices exist.
    if (prevNotices !== notices && Object.keys(notices).length === 0) {
      prevNotices = notices
      prevTabs = undefined
      prevPtys = undefined
      prevResult = EMPTY_CODEX_RESTART_STATUS_SUMMARY
      return prevResult
    }
    if (
      prevResult &&
      prevNotices === notices &&
      prevTabs === state.tabsByWorktree &&
      prevPtys === state.ptyIdsByTabId
    ) {
      return prevResult
    }
    prevNotices = notices
    prevResult = summarizeCodexRestartStatus({
      tabsByWorktree: state.tabsByWorktree,
      ptyIdsByTabId: state.ptyIdsByTabId,
      codexRestartNoticeByPtyId: notices
    })
    // Dismissed and scheduled notices no longer depend on tab or PTY membership.
    const needsMembership = prevResult.staleSessionCount > 0
    prevTabs = needsMembership ? state.tabsByWorktree : undefined
    prevPtys = needsMembership ? state.ptyIdsByTabId : undefined
    return prevResult
  }
}

export function CodexRestartStatusPrompt({
  inline = false,
  waiting = false
}: { inline?: boolean; waiting?: boolean } = {}): React.JSX.Element | null {
  const t = useTranslate()
  const selectStaleCodexStatus = useMemo(() => createCodexRestartStatusSelector(), [])
  const staleCodexStatus = useAppStore(selectStaleCodexStatus)
  const queuePaneAccountRestarts = appStoreActions.queuePaneAccountRestarts

  if (staleCodexStatus.staleTabCount === 0) {
    return null
  }

  const restart = () => queuePaneAccountRestarts(staleCodexStatus.stalePtyIds, 'codex')
  const button = (
    <Button
      type="button"
      disabled={waiting}
      aria-label={
        inline
          ? t('accounts.picker.restartAll', 'Restart {{count}} Codex sessions across all hosts', {
              count: staleCodexStatus.staleSessionCount,
              defaultValue_one: 'Restart one Codex session across all hosts'
            })
          : undefined
      }
      onClick={inline ? restart : undefined}
      variant="outline"
      size="xs"
      className="shrink-0"
    >
      {staleCodexStatus.staleSessionCount === 1
        ? t('auto.components.status.bar.StatusBar.6cd6650b4c', 'Restart Session')
        : t('auto.components.status.bar.StatusBar.cd9d7b40ff', 'Restart {{value0}} Sessions', {
            value0: staleCodexStatus.staleSessionCount
          })}
    </Button>
  )
  return (
    <div className="mx-1 mb-1 flex items-center gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-2 py-1.5">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-warning-text" />
      <div className="min-w-0 flex-1 text-xs font-medium text-status-warning-text">
        {/* Why: notices are per-PTY-session but restart is per-pane; show both counts so split panes don't look wrong. */}
        {inline ? <div>{t('accounts.picker.allHosts', 'Across all hosts')}</div> : null}
        {t(
          'auto.components.status.bar.StatusBar.staleCodexSessions',
          '{{count}} Codex sessions are still on the old account.',
          {
            count: staleCodexStatus.staleSessionCount,
            defaultValue_one: '{{count}} Codex session is still on the old account.'
          }
        )}
        {staleCodexStatus.staleWorktreeCount > 1 ? (
          <span className="mt-0.5 block text-2xs font-normal text-muted-foreground">
            {t(
              'auto.components.status.bar.StatusBar.59c6e7b4e0',
              'Visible sessions restart now. Others restart when their worktree becomes active.'
            )}
          </span>
        ) : null}
      </div>
      {inline ? (
        button
      ) : (
        <DropdownMenuItem
          asChild
          onSelect={(event) => {
            event.preventDefault()
            restart()
          }}
        >
          {button}
        </DropdownMenuItem>
      )}
    </div>
  )
}

export function AccountRuntimeToggle<TGroup extends { key: string; label: string }>({
  groups,
  value,
  onChange,
  ariaLabel
}: {
  groups: TGroup[]
  value: string
  onChange: (group: TGroup) => void
  ariaLabel: string
}): React.JSX.Element | null {
  if (groups.length <= 1) {
    return null
  }

  return (
    <div className="px-2 pt-2">
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className="inline-flex w-full items-center rounded-md border border-border bg-background/50 p-0.5"
      >
        {groups.map((group) => {
          const active = group.key === value
          return (
            <button
              key={group.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(group)}
              className={`min-w-0 flex-1 rounded-sm px-2 py-1 text-center text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                active
                  ? 'bg-accent font-medium text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <span className="block truncate">{group.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
