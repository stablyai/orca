import type React from 'react'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotRowDetails } from '@/components/bots/BotHoverDetails'
import { botHostDownText } from '@/components/bots/BotRowActivityLine'
import { useBotComputerLabel } from '@/components/bots/use-bot-host-label'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboNewAgentDialog } from './QuiboNewAgentDialog'
import { QuiboSidebarBlock, QuiboSidebarGap, QuiboSidebarRow } from './QuiboSidebarBlock'
import { QuiboStandingSessionLook } from './QuiboStandingSessionLook'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import type { QuiboStandingSession } from './quibo-standing-sessions'
import { useQuiboStandingBots } from './use-quibo-standing-bots'
import { standingRoleName } from './use-quibo-standing-sessions'

function AgentRow({
  icon,
  name,
  computer,
  state,
  current,
  onOpen
}: {
  icon: React.ReactNode
  name: string
  computer: string | null
  state: React.ReactNode
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <QuiboSidebarRow
      data-testid="quibo-sidebar-agent"
      current={current}
      title={[name, computer].filter(Boolean).join(' · ')}
      onClick={onOpen}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {state}
    </QuiboSidebarRow>
  )
}

function AgentState({
  status,
  label = getWorktreeStatusLabel(status)
}: {
  status: WorktreeStatus
  label?: string
}): React.JSX.Element {
  return status === 'permission' ? (
    <QuiboAgentWaitingBadge />
  ) : (
    <span title={label} className="inline-flex shrink-0">
      <StatusIndicator status={status} showTooltip={false} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  )
}

function LoadedBotState({ bot, home }: { bot: Bot; home: FolderWorkspace }): React.JSX.Element {
  const t = useTranslate()
  const { status, down } = useBotRowDetails(bot, home, { skipHostReads: true })
  if (down || bot.paused) {
    return (
      <span className="shrink-0 text-[11px]">
        {down ? botHostDownText(t, down) : t('bots.row.paused', 'Paused')}
      </span>
    )
  }
  return status === 'active' ? (
    <AgentState status={status} label={t('bots.row.idle', 'Idle')} />
  ) : (
    <AgentState status={status} />
  )
}

function BotRow({
  bot,
  home,
  current,
  onOpen
}: {
  bot: Bot
  home: FolderWorkspace | null
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <AgentRow
      icon={<BotAvatar bot={bot} className="size-4 rounded-sm text-[9px]" />}
      name={bot.name}
      computer={useBotComputerLabel(bot.hostId)}
      state={home ? <LoadedBotState bot={bot} home={home} /> : null}
      current={current}
      onOpen={onOpen}
    />
  )
}

/** The agents that Agents lists under "Your agents", one click away from any screen. */
export function QuiboSidebarAgents({
  standing,
  sessionsReadings,
  sessionVisible,
  onOpenStanding,
  onBotOpened,
  onOpenAgents
}: {
  standing: readonly QuiboStandingSession[]
  /** The computers whose sessions are not known, or not yet. */
  sessionsReadings: readonly QuiboSessionsReading[]
  /** A terminal or chat is on screen. */
  sessionVisible: boolean
  onOpenStanding: (agent: QuiboStandingSession) => void
  onBotOpened: () => void
  onOpenAgents: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { enabled, bots, pending, unreadNames, open } = useQuiboStandingBots(onBotOpened)
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeTabId = useAppStoreKey('activeTabId')
  const [creating, setCreating] = useState(false)
  const unread =
    (enabled && unreadNames.length > 0) ||
    sessionsReadings.some(({ state }) => state === 'offline' || state === 'unread')
  const loading = (enabled && pending) || sessionsReadings.length > 0

  return (
    <QuiboSidebarBlock testId="quibo-sidebar-agents" title={t('quibo.shell.nav.agents', 'Agents')}>
      {standing.map((agent) => (
        <QuiboStandingSessionLook key={agent.key} agent={agent}>
          {({ icon, status }) => (
            <AgentRow
              icon={icon(14)}
              name={standingRoleName(t, agent.role)}
              computer={agent.session.computerName}
              state={<AgentState status={status} />}
              current={sessionVisible && agent.session.active && agent.tabId === activeTabId}
              onOpen={() => onOpenStanding(agent)}
            />
          )}
        </QuiboStandingSessionLook>
      ))}
      {bots.map(({ key, bot, home }) => (
        <BotRow
          key={key}
          bot={bot}
          home={home}
          current={sessionVisible && activeWorktreeId === folderWorkspaceKey(bot.folderWorkspaceId)}
          onOpen={() => open(bot)}
        />
      ))}
      {unread ? (
        <QuiboSidebarGap
          warning
          label={t('quibo.shell.sidebar.agentsUnread', 'Some agents could not be read')}
          onOpen={onOpenAgents}
        />
      ) : loading ? (
        <QuiboSidebarGap
          label={t('quibo.shell.sidebar.agentsLoading', 'Reading agents…')}
          onOpen={onOpenAgents}
        />
      ) : null}
      {enabled ? (
        <QuiboSidebarRow data-testid="quibo-sidebar-new-agent" onClick={() => setCreating(true)}>
          <Plus className="size-3.5 shrink-0" />
          {t('quibo.shell.sidebar.newAgent', 'New agent')}
        </QuiboSidebarRow>
      ) : null}
      {creating ? <QuiboNewAgentDialog onClose={() => setCreating(false)} /> : null}
    </QuiboSidebarBlock>
  )
}
