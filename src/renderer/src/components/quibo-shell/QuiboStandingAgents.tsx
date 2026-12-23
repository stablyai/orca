import type React from 'react'
import { useState, useSyncExternalStore } from 'react'
import { Brain, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotRowDetails } from '@/components/bots/BotHoverDetails'
import { botHostDownText } from '@/components/bots/BotRowActivityLine'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { LazyBotCreationDialog } from '@/components/bots/lazy-bot-dialogs'
import { useBotComputerLabel } from '@/components/bots/use-bot-host-label'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  openBotHomeTab,
  subscribeToBotCatalog,
  useBotHomeWorkspaces,
  useBots,
  useBotsEnabled
} from '@/lib/bot-catalog'
import {
  readBotHostIds,
  readBotHostListFailed,
  readBotHostListed,
  readBotHostState,
  readHasBot,
  readKnownNoBot,
  readUpdateNeededBotHosts
} from '@/lib/bot-catalog-snapshot'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { isBotHome } from '../../../../shared/bots/bot-homes'
import { normalizeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { QuiboAgentsNote, QuiboAgentsSection } from './QuiboAgentsSection'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboBotMemorySheet } from './QuiboBotMemorySheet'

const NO_GROUPS: never[] = []

/** Computers whose bots are not known: the read failed, or they are away or too old to answer. */
const readUnreadHosts = (): string =>
  [
    ...readBotHostIds().filter(
      (id) =>
        !readBotHostListed(id) && (readBotHostListFailed(id) || readBotHostState(id) !== 'live')
    ),
    ...readUpdateNeededBotHosts()
  ].join('\n')
const readKnownNone = (): boolean => readBotHostIds().length > 0 && readKnownNoBot()

function BotRowView({
  bot,
  computerLabel,
  status,
  description,
  onOpen,
  onOpenMemory
}: {
  bot: Bot
  computerLabel: string
  status: React.ReactNode
  description?: string | null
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
        <BotAvatar bot={bot} className="size-8 shrink-0 rounded-md text-sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{bot.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {[computerLabel, description].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
      </button>
      {onOpenMemory ? (
        <Button
          variant="outline"
          size="xs"
          onClick={onOpenMemory}
          aria-label={t('quibo.shell.agents.memoryOf', 'Memory of {{name}}', { name: bot.name })}
        >
          <Brain />
          <span className="max-sm:hidden">{t('quibo.shell.agents.memory', 'Memory')}</span>
        </Button>
      ) : null}
    </li>
  )
}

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
    <BotRowView
      bot={bot}
      computerLabel={useComputerLabel(bot)}
      status={label}
      description={description}
      {...actions}
    />
  )
}

/** Its folder is not loaded yet, so nothing is known about what it does; opening it loads it. */
function UnloadedBotRow({ bot, onOpen }: RowProps): React.JSX.Element {
  return (
    <BotRowView bot={bot} computerLabel={useComputerLabel(bot)} status={null} onOpen={onOpen} />
  )
}

/** The person's lasting agents: Orca's bots, on every computer. */
export function QuiboStandingAgents({
  onOpened,
  onOpenBotSettings
}: {
  /** The bot's chat is on the workbench. */
  onOpened: () => void
  onOpenBotSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const homes = useBotHomeWorkspaces(bots, NO_GROUPS)
  const knownNone = useSyncExternalStore(subscribeToBotCatalog, readKnownNone)
  const pending = useSyncExternalStore(subscribeToBotCatalog, readHasBot) === null
  const unread = useSyncExternalStore(subscribeToBotCatalog, readUnreadHosts)
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null)
  const [memoryBot, setMemoryBot] = useState<Bot | null>(null)
  const open = (bot: Bot): void => {
    void openBotHomeTab(bot)
      .then((opened) => opened && onOpened())
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const unreadNames = unread
    .split('\n')
    .flatMap((id) => normalizeExecutionHostId(id) ?? [])
    .map((id) => selectExecutionHostDisplayLabel(useAppStore.getState(), id, { t }))

  return (
    <QuiboAgentsSection
      testId="quibo-standing-agents"
      title={t('quibo.shell.agents.yourAgents', 'Your agents')}
      count={bots.length}
      action={
        enabled ? (
          <Button
            variant="outline"
            size="xs"
            data-testid="quibo-new-bot"
            onClick={() => setDialog('new')}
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
      ) : bots.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {bots.map((bot) => {
            const home = homes.find((folder) => isBotHome(folder, bot))
            const row = {
              bot,
              onOpen: () => open(bot),
              onOpenMemory: () => setMemoryBot(bot)
            }
            const key = `${bot.hostId}:${bot.id}`
            return home ? (
              <LoadedBotRow key={key} home={home} {...row} />
            ) : (
              <UnloadedBotRow key={key} {...row} />
            )
          })}
        </ul>
      ) : knownNone ? (
        <QuiboAgentsNote>
          {unread
            ? t('quibo.shell.agents.noBotsRead', 'The other computers have no agents of your own.')
            : t(
                'quibo.shell.agents.noBots',
                'You have no agents of your own yet. A bot keeps its own chat and memory on the computer you choose.'
              )}
        </QuiboAgentsNote>
      ) : unread && !pending ? null : (
        <QuiboAgentsNote>
          {t('quibo.shell.agents.botsLoading', 'Reading your bots…')}
        </QuiboAgentsNote>
      )}
      {dialog ? (
        <LazyBotCreationDialog
          mode={dialog}
          onClose={() => setDialog(null)}
          onCreated={() => setDialog(null)}
          onImport={() => setDialog('import')}
        />
      ) : null}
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
