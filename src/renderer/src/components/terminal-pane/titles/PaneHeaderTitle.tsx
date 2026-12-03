import { memo } from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ShellIcon } from '@/components/terminal/shells/ShellIcon'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import { useTranslate } from '@/i18n/use-translate'
import { usePaneHeaderTitle } from './use-pane-header-title'

type PaneHeaderTitleProps = {
  tabId: string
  worktreeId: string
  leafId: string
  paneId: number
  userTitle: string | undefined
  folderPath: string
  onStartRename: (paneId: number, prefill: string) => void
}

/** A split pane's identity: status glyph, agent or shell icon, title, then a muted sub-label. */
export const PaneHeaderTitle = memo(function PaneHeaderTitle({
  tabId,
  worktreeId,
  leafId,
  paneId,
  userTitle,
  folderPath,
  onStartRename
}: PaneHeaderTitleProps): React.JSX.Element {
  const t = useTranslate()
  const { title, subLabel, agentType, shell, dotState, unread } = usePaneHeaderTitle({
    tabId,
    worktreeId,
    leafId,
    paneId,
    userTitle,
    folderPath
  })
  return (
    <>
      <span className="pane-title-lead" data-agent-icon={agentType ?? undefined}>
        {unread ? (
          <FilledBellIcon
            className="size-3 text-amber-500"
            aria-label={t(
              'auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea',
              'Unread agent completion'
            )}
          />
        ) : dotState ? (
          <AgentStateDot state={dotState} size="md" title={null} />
        ) : null}
        <span className="pane-title-icon" aria-hidden>
          {agentType ? (
            <AgentTypeIcon agentType={agentType} size={12} />
          ) : (
            <ShellIcon shell={shell} size={12} />
          )}
        </span>
      </span>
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
      {subLabel ? <span className="pane-title-sub">{subLabel}</span> : null}
    </>
  )
})
