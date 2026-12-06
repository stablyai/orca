import { memo } from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ShellIcon } from '@/components/terminal/shells/ShellIcon'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import { useTranslate } from '@/i18n/use-translate'
import { usePaneHeaderTitle, type PaneHeaderTabSources } from './use-pane-header-title'

type PaneHeaderTitleProps = {
  tabId: string
  leafId: string
  paneId: number
  userTitle: string | undefined
  folderPath: string
  tabSources: PaneHeaderTabSources
  /** Session-restore notice; takes the sub-label's place while the pane's banner would be covered. */
  notice: string | null
  onStartRename: (paneId: number, prefill: string) => void
}

/** A split pane's identity: status/agent glyphs when present, title, then a muted sub-label. */
export const PaneHeaderTitle = memo(function PaneHeaderTitle({
  tabId,
  leafId,
  paneId,
  userTitle,
  folderPath,
  tabSources,
  notice,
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
  const detail = notice ?? subLabel
  return (
    <>
      {/* The tooltip sits on the lead too: below 64px the title text is hidden when a lead is shown. */}
      <span
        className="pane-title-lead"
        title={title}
        data-agent-icon={iconAgentType ?? undefined}
        data-shell-icon={iconAgentType ? undefined : (tabSources.shell ?? 'generic')}
      >
        {unread ? (
          <span role="img" aria-label={unreadLabel} className="inline-flex">
            <FilledBellIcon className="size-3 text-unread-bell" />
          </span>
        ) : dotState ? (
          <AgentStateDot state={dotState} size="md" title={null} progress={progress} />
        ) : null}
        <span className="inline-flex" aria-hidden>
          {iconAgentType ? (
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
    </>
  )
})
