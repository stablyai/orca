import type React from 'react'
import { useState } from 'react'
import { Brain, Plus } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotRowDetails } from '@/components/bots/BotHoverDetails'
import { botHostDownText } from '@/components/bots/BotRowActivityLine'
import { useBotComputerLabel } from '@/components/bots/use-bot-host-label'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { QuiboAgentsNote, QuiboAgentsSection } from './QuiboAgentsSection'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboBotMemorySheet } from './QuiboBotMemorySheet'
import { QuiboNewAgentDialog } from './QuiboNewAgentDialog'
import { QuiboStandingSessionLook } from './QuiboStandingSessionLook'
import type { QuiboStandingSession } from './quibo-standing-sessions'
import { useQuiboStandingBots } from './use-quibo-standing-bots'
import { standingRoleName } from './use-quibo-standing-sessions'

function StandingRow({
  avatar,
  name,
  detail,
  status,
  onOpen,
  onOpenMemory
}: {
  avatar: React.ReactNode
  name: string
  detail: string
  status: React.ReactNode
  onOpen: () => void
  onOpenMemory?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <li
      data-testid="quibo-standing-agent"
      className="flex items-center gap-2 pr-3 transition-colors hover:bg-accent"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {avatar}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{detail}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
      </button>
      {onOpenMemory ? (
        <Button
          variant="outline"
          size="xs"
          onClick={onOpenMemory}
          aria-label={t('quibo.shell.agents.memoryOf', 'Memory of {{name}}', { name })}
        >
          <Brain />
          <span className="max-sm:hidden">{t('quibo.shell.agents.memory', 'Memory')}</span>
        </Button>
      ) : null}
    </li>
  )
}

/** An agent of the organisation that runs in a terminal. */
function SessionRow({
  agent,
  onOpen
}: {
  agent: QuiboStandingSession
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { session } = agent
  return (
    <QuiboStandingSessionLook agent={agent}>
      {({ icon, status }) => (
        <StandingRow
          avatar={
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary">
              {icon(16)}
            </span>
          }
          name={standingRoleName(t, agent.role)}
          detail={[session.computerName, session.subtitle].join(' · ')}
          status={
            status === 'permission' ? (
              <QuiboAgentWaitingBadge />
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <StatusIndicator status={status} aria-hidden />
                {getWorktreeStatusLabel(status)}
              </span>
            )
          }
          onOpen={onOpen}
        />
      )}
    </QuiboStandingSessionLook>
  )
}

const botAvatar = (bot: Bot): React.JSX.Element => (
  <BotAvatar bot={bot} className="size-8 shrink-0 rounded-md text-sm" />
)

type RowProps = { bot: Bot; onOpen: () => void; onOpenMemory: () => void }

function useComputerLabel(bot: Bot): string {
  const t = useTranslate()
  return useBotComputerLabel(bot.hostId) ?? t('quibo.shell.computers.thisComputer', 'This computer')
}

function LoadedBotRow({ bot, home, ...actions }: RowProps & { home: FolderWorkspace }) {
  const t = useTranslate()
  const { status, down, description } = useBotRowDetails(bot, home)
  const label = down ? (
    botHostDownText(t, down)
  ) : bot.paused ? (
    t('bots.row.paused', 'Paused')
  ) : status === 'permission' ? (
    <QuiboAgentWaitingBadge />
  ) : status === 'active' ? (
    t('bots.row.idle', 'Idle')
  ) : (
    getWorktreeStatusLabel(status)
  )
  return (
    <StandingRow
      avatar={botAvatar(bot)}
      name={bot.name}
      detail={[useComputerLabel(bot), description].filter(Boolean).join(' · ')}
      status={label}
      {...actions}
    />
  )
}

/** Its folder is not loaded yet, so nothing is known about what it does; opening it loads it. */
function UnloadedBotRow({ bot, onOpen }: RowProps): React.JSX.Element {
  return (
    <StandingRow
      avatar={botAvatar(bot)}
      name={bot.name}
      detail={useComputerLabel(bot)}
      status={null}
      onOpen={onOpen}
    />
  )
}

/** The agents that last: the organisation's own, and Orca's bots on every computer. */
export function QuiboStandingAgents({
  standing,
  onOpenStanding,
  onOpened,
  onOpenBotSettings
}: {
  standing: readonly QuiboStandingSession[]
  onOpenStanding: (agent: QuiboStandingSession) => void
  /** The bot's chat is on the workbench. */
  onOpened: () => void
  onOpenBotSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { enabled, bots, knownNone, pending, unreadNames, open } = useQuiboStandingBots(onOpened)
  const [creating, setCreating] = useState(false)
  const [memoryBot, setMemoryBot] = useState<Bot | null>(null)

  return (
    <QuiboAgentsSection
      testId="quibo-standing-agents"
      title={t('quibo.shell.agents.yourAgents', 'Your agents')}
      count={standing.length + bots.length}
      action={
        enabled ? (
          <Button
            variant="outline"
            size="xs"
            data-testid="quibo-new-bot"
            onClick={() => setCreating(true)}
          >
            <Plus />
            {t('quibo.shell.agents.newBot', 'New bot')}
          </Button>
        ) : null
      }
    >
      {enabled && unreadNames.length > 0 ? (
        <QuiboAgentsNote warning>
          {t(
            'quibo.shell.agents.botsUnread',
            'Could not read the bots on {{computers}}. There may be more than shown here.',
            { computers: unreadNames.join(', ') }
          )}
        </QuiboAgentsNote>
      ) : null}
      {standing.length > 0 || bots.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {standing.map((agent) => (
            <SessionRow key={agent.key} agent={agent} onOpen={() => onOpenStanding(agent)} />
          ))}
          {bots.map(({ key, bot, home }) => {
            const row = { bot, onOpen: () => open(bot), onOpenMemory: () => setMemoryBot(bot) }
            return home ? (
              <LoadedBotRow key={key} home={home} {...row} />
            ) : (
              <UnloadedBotRow key={key} {...row} />
            )
          })}
        </ul>
      ) : null}
      {!enabled ? (
        <QuiboAgentsNote>
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex-1">
              {t('quibo.shell.agents.botsOff', 'Bots are turned off in Settings.')}
            </span>
            <Button variant="outline" size="xs" onClick={onOpenBotSettings}>
              {t('quibo.shell.agents.botSettings', 'Bot settings')}
            </Button>
          </div>
        </QuiboAgentsNote>
      ) : standing.length > 0 || bots.length > 0 ? null : knownNone ? (
        <QuiboAgentsNote>
          {unreadNames.length > 0
            ? t('quibo.shell.agents.noBotsRead', 'The other computers have no agents of your own.')
            : t(
                'quibo.shell.agents.noBots',
                'You have no agents of your own yet. A bot keeps its own chat and memory on the computer you choose.'
              )}
        </QuiboAgentsNote>
      ) : unreadNames.length > 0 && !pending ? null : (
        <QuiboAgentsNote>
          {t('quibo.shell.agents.botsLoading', 'Reading your bots…')}
        </QuiboAgentsNote>
      )}
      {creating ? <QuiboNewAgentDialog onClose={() => setCreating(false)} /> : null}
      {memoryBot ? (
        <QuiboBotMemorySheet
          bot={memoryBot}
          onClose={() => setMemoryBot(null)}
          onOpenedAsFile={onOpened}
        />
      ) : null}
    </QuiboAgentsSection>
  )
}
