import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { FilledBellIcon } from '../../sidebar/workspace-card/identity/worktree-card-glyphs'
import { ShellIcon } from '../../terminal/shells/ShellIcon'
import {
  terminalTabActivityToAgentDotState,
  type TerminalTabActivityStatus
} from './terminal-tab-activity-status'
import { useTranslate } from '@/i18n/use-translate'

type TerminalTabLeadingIconProps = {
  agent: string | null
  activityStatus: TerminalTabActivityStatus
  shell: TerminalTab['shellOverride']
  showUnreadActivity: boolean
  isActive: boolean
  /** Program-reported 0–100 for the tab's live work; fills the state ring. */
  progress?: number
  /** Shown in place of the agent's icon: a bot's tabs show the bot's picture. */
  identity?: React.ReactNode
  executionHostId?: string
}

type TerminalTabAgentIdentityIconProps = {
  agent: string
  isActive: boolean
  className?: string
  executionHostId?: string
}

function TerminalTabAgentIdentityIcon({
  agent,
  isActive,
  className,
  executionHostId
}: TerminalTabAgentIdentityIconProps): React.JSX.Element {
  return (
    <span
      className={cn('inline-flex', !isActive && 'opacity-70', className)}
      data-agent-icon={agent}
      aria-hidden
    >
      <AgentIcon agent={agent} size={12} executionHostId={executionHostId} />
    </span>
  )
}

export function TerminalTabLeadingIcon({
  agent,
  activityStatus,
  shell,
  showUnreadActivity,
  isActive,
  progress,
  identity,
  executionHostId
}: TerminalTabLeadingIconProps): React.JSX.Element {
  const t = useTranslate()
  const identityIcon = identity ? (
    <span className={cn('inline-flex', !isActive && 'opacity-70')} aria-hidden>
      {identity}
    </span>
  ) : agent ? (
    <TerminalTabAgentIdentityIcon
      agent={agent}
      isActive={isActive}
      executionHostId={executionHostId}
    />
  ) : null
  if (showUnreadActivity) {
    return (
      <span
        data-testid="tab-activity-bell"
        data-tab-activity-mark=""
        aria-label={t(
          'auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea',
          'Unread agent completion'
        )}
        className="mr-1 inline-flex shrink-0 items-center gap-1"
      >
        <FilledBellIcon className="size-3 text-amber-500 drop-shadow-sm" />
        {identityIcon}
      </span>
    )
  }

  // Live and error states show a dot beside identity; seen done and idle show only the identity icon.
  const dotState = terminalTabActivityToAgentDotState(activityStatus)
  if (dotState) {
    return (
      <span
        data-testid="tab-agent-activity-indicator"
        data-tab-activity-mark=""
        data-agent-activity-status={activityStatus}
        className="mr-1 inline-flex shrink-0 items-center gap-1"
      >
        {/* Why: the state glyph is self-describing and the tab title already has a tooltip; hover here stays quiet. */}
        <AgentStateDot state={dotState} size="md" title={null} progress={progress} />
        {/* Keep agent identity beside activity so parallel tabs remain distinguishable. */}
        {identityIcon}
      </span>
    )
  }

  if (identity) {
    return <span className="mr-1 inline-flex shrink-0">{identityIcon}</span>
  }

  if (agent) {
    return (
      <TerminalTabAgentIdentityIcon
        agent={agent}
        isActive={isActive}
        executionHostId={executionHostId}
        className="mr-1 shrink-0"
      />
    )
  }

  return (
    <span
      className={`mr-1 inline-flex shrink-0 ${isActive ? '' : 'opacity-70'}`}
      data-shell-icon={shell ?? 'generic'}
      aria-hidden
    >
      <ShellIcon shell={shell} size={12} />
    </span>
  )
}
