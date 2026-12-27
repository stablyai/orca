import { Badge } from '@/components/ui/badge'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import {
  AgentStateDot,
  agentStateProgressLabel,
  type AgentDotState
} from '@/components/agent/status/AgentStateDot'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import { FilledBellIcon } from '../../sidebar/workspace-card/identity/worktree-card-glyphs'
import { ShellIcon } from '../../terminal/shells/ShellIcon'
import {
  terminalTabActivityToAgentDotState,
  type TerminalTabActivityFlags,
  type TerminalTabActivityStatus
} from './terminal-tab-activity-status'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function unreadLabel(t: Translate) {
  return t('auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea', 'Unread agent completion')
}

export function tabBackgroundActivity(
  children: TerminalTabActivityFlags['chatChildren'],
  status: TerminalTabActivityStatus,
  unread: boolean,
  progress: number | undefined,
  t: Translate
) {
  if (!children) {
    return undefined
  }
  const { running, held, unavailable } = children
  let dot: AgentDotState | null = terminalTabActivityToAgentDotState(status)
  if (held && (dot === 'working' || dot === 'monitoring')) {
    dot = running ? null : unavailable ? 'unverifiable' : 'monitoring'
  }
  const label = running
    ? t(
        'auto.components.NativeChatResumeOnRestartModal.activityMonitorCount',
        'Monitoring {{count}} background tasks',
        {
          count: running,
          defaultValue_one: 'Monitoring {{count}} background task'
        }
      )
    : undefined
  const state = unread
    ? unreadLabel(t)
    : dot
      ? agentStateProgressLabel(dot, progress, agentStateLabel(dot, t))
      : undefined
  return { running, dot, label, description: [state, label].filter(Boolean).join(' · ') }
}

export type TabBackgroundActivity = ReturnType<typeof tabBackgroundActivity>

type TerminalTabLeadingIconProps = {
  agent: TerminalAgent | null
  activityStatus: TerminalTabActivityStatus
  shell: TerminalTab['shellOverride']
  showUnreadActivity: boolean
  isActive: boolean
  /** Program-reported 0–100 for the tab's live work; fills the state ring. */
  progress?: number
  /** Shown in place of the agent's icon: a bot's tabs show the bot's picture. */
  identity?: React.ReactNode
  background?: TabBackgroundActivity
}

type TerminalTabAgentIdentityIconProps = {
  agent: TerminalAgent
  isActive: boolean
  className?: string
}

function TerminalTabAgentIdentityIcon({
  agent,
  isActive,
  className
}: TerminalTabAgentIdentityIconProps): React.JSX.Element {
  return (
    <span
      className={cn('inline-flex', !isActive && 'opacity-70', className)}
      data-agent-icon={agent}
      aria-hidden
    >
      <AgentIcon agent={agent} size={12} />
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
  background
}: TerminalTabLeadingIconProps): React.JSX.Element {
  const t = useTranslate()
  const identityIcon = identity ? (
    <span className={cn('inline-flex', !isActive && 'opacity-70')} aria-hidden>
      {identity}
    </span>
  ) : agent ? (
    <TerminalTabAgentIdentityIcon agent={agent} isActive={isActive} />
  ) : null
  const count = background?.running ? (
    <Badge
      variant="runningCount"
      role="img"
      aria-label={background.label}
      data-tab-running-children={background.running}
    >
      {background.running > 9 ? '9+' : background.running}
    </Badge>
  ) : null
  const dotState = background ? background.dot : terminalTabActivityToAgentDotState(activityStatus)
  if (showUnreadActivity || dotState || count) {
    const mark = showUnreadActivity ? (
      <FilledBellIcon className="size-3 shrink-0 text-unread-bell drop-shadow-sm" />
    ) : dotState ? (
      <AgentStateDot state={dotState} size="md" title={null} progress={progress} />
    ) : null
    return (
      <span
        data-testid={showUnreadActivity ? 'tab-activity-bell' : 'tab-agent-activity-indicator'}
        data-tab-activity-mark=""
        data-agent-activity-status={showUnreadActivity ? undefined : activityStatus}
        aria-label={showUnreadActivity ? (background?.description ?? unreadLabel(t)) : undefined}
        className={cn(
          'mr-1 inline-flex shrink-0 items-center',
          count ? 'gap-0.5 @max-[46px]/pinned-home:-ml-1.5' : 'gap-1'
        )}
      >
        {/* Keep both marks within one status column at the tab strip’s minimum width. */}
        {mark && count ? (
          <span className="inline-flex min-w-max flex-col items-center">
            {mark}
            {count}
          </span>
        ) : (
          (mark ?? count)
        )}
        {identityIcon}
      </span>
    )
  }

  if (identity) {
    return <span className="mr-1 inline-flex shrink-0">{identityIcon}</span>
  }

  if (agent) {
    return (
      <TerminalTabAgentIdentityIcon agent={agent} isActive={isActive} className="mr-1 shrink-0" />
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
