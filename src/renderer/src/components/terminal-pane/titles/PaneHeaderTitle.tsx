import { memo } from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ShellIcon } from '@/components/terminal/shells/ShellIcon'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import { useTranslate } from '@/i18n/use-translate'
import { ClaudeTerminalAccountIcon } from '@/components/provider-accounts/ClaudeTerminalAccount'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { cn } from '@/lib/class-names'
import { usePaneHeaderTitle, type PaneHeaderTabSources } from './use-pane-header-title'

type PaneHeaderTitleProps = {
  tabId: string
  leafId: string
  paneId: number
  isActivePane: boolean
  userTitle: string | undefined
  folderPath: string
  tabSources: PaneHeaderTabSources
  /** Session-restore notice; takes the sub-label's place while the pane's banner would be covered. */
  notice: string | null
  onBeginPaneDrag?: (paneId: number, handle: HTMLElement, event: PointerEvent) => void
  onStartRename: (paneId: number, prefill: string) => void
}

type PaneHeaderStatusPill = 'needs-input' | 'failed'

function statusPillForDotState(dotState: string | null): PaneHeaderStatusPill | null {
  if (dotState === 'blocked' || dotState === 'waiting' || dotState === 'permission') {
    return 'needs-input'
  }
  if (dotState === 'failed') {
    return 'failed'
  }
  return null
}

/** A terminal pane's identity: status/agent glyphs when present, title, muted sub-label, and top-right attention pill. */
export const PaneHeaderTitle = memo(function PaneHeaderTitle({
  tabId,
  leafId,
  paneId,
  isActivePane,
  userTitle,
  folderPath,
  tabSources,
  notice,
  onBeginPaneDrag,
  onStartRename
}: PaneHeaderTitleProps): React.JSX.Element {
  const t = useTranslate()
  const { title, subLabel, agentType, isProgramStatus, dotState, progress, unread } =
    usePaneHeaderTitle({
      tabId,
      leafId,
      paneId,
      userTitle,
      folderPath,
      tabSources
    })
  const iconAgentType =
    agentType && !(agentType === 'unknown' && isProgramStatus) ? agentType : null
  const unreadLabel =
    agentType && !isProgramStatus
      ? t('auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea', 'Unread agent completion')
      : t('sidebar.cardSlot.unread', 'Unread result')
  const iconLabel = iconAgentType && subLabel ? subLabel : undefined
  const detail = notice ?? (agentType ? null : subLabel)
  const statusPill = unread ? null : statusPillForDotState(dotState)
  const leadDotState = statusPill ? null : dotState
  // Attention/failure pills live on inactive split panes and dismiss naturally when the user focuses the pane.
  const visibleStatusPill = isActivePane ? null : statusPill
  const statusPillLabel =
    visibleStatusPill === 'needs-input'
      ? t('auto.components.sidebar.titleDerivedAgentRows.needsInput', 'Needs input')
      : visibleStatusPill === 'failed'
        ? t('auto.components.AgentStateDot.failed', 'Failed')
        : null
  return (
    <>
      {/* The tooltip sits on the lead too: below 64px the title text is hidden when a lead is shown. */}
      <span
        className={cn(
          'pane-title-lead',
          onBeginPaneDrag && 'self-stretch cursor-grab active:cursor-grabbing'
        )}
        onPointerDown={(event) => onBeginPaneDrag?.(paneId, event.currentTarget, event.nativeEvent)}
        title={title}
        data-agent-icon={iconAgentType ?? undefined}
        data-shell-icon={iconAgentType ? undefined : (tabSources.shell ?? 'generic')}
      >
        {unread ? (
          <span role="img" aria-label={unreadLabel} className="inline-flex">
            <FilledBellIcon className="size-3 text-unread-bell" />
          </span>
        ) : leadDotState ? (
          <AgentStateDot state={leadDotState} size="md" title={null} progress={progress} />
        ) : null}
        <span
          className="inline-flex"
          role={iconAgentType === 'claude' ? undefined : iconLabel ? 'img' : undefined}
          aria-label={iconAgentType === 'claude' ? undefined : iconLabel}
          aria-hidden={iconAgentType === 'claude' ? undefined : !iconLabel}
        >
          {iconAgentType === 'claude' ? (
            <ClaudeTerminalAccountIcon paneKey={makePaneKey(tabId, leafId)} />
          ) : iconAgentType ? (
            <AgentTypeIcon agentType={iconAgentType} size={12} />
          ) : (
            <ShellIcon shell={tabSources.shell} size={12} />
          )}
        </span>
      </span>
      <span className="pane-title-labels">
        <button
          type="button"
          className="pane-title-text"
          title={title}
          onClick={() => onStartRename(paneId, title)}
          aria-label={t(
            'auto.components.terminal.pane.TerminalPane.cc5a2dc706',
            'Edit pane title: {{value0}}',
            { value0: title }
          )}
        >
          {title}
        </button>
        {detail ? <span className="pane-title-sub">{detail}</span> : null}
      </span>
      {visibleStatusPill && statusPillLabel ? (
        <span
          className="pane-title-status-pill"
          data-pane-status-pill={visibleStatusPill}
          data-tone={visibleStatusPill === 'failed' ? 'danger' : 'warning'}
        >
          <span className="pane-title-status-pill-dot" aria-hidden="true" />
          {statusPillLabel}
        </span>
      ) : null}
    </>
  )
})
