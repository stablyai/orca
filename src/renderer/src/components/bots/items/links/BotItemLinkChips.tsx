// An item's links as one or two lines of chips under its frozen title, so they stay in view while the
// owner reads and answers lower down. Each chip opens its link as its row in the full list would; the
// chips with no room go behind "+N", whose popover lists every link as full rows.
import { GitPullRequest, Link2, Square } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItemLinkView } from '../../../../../../shared/bots/items/bot-items'
import {
  BOT_ITEM_LINK_ROWS,
  botItemLinkPage,
  botItemLinkRows,
  botItemWorkerRow,
  type BotItemLinkRow
} from '../../../../../../shared/bots/items/bot-item-link-rows'
import { botItemLinkChipOrder } from '../../../../../../shared/bots/items/bot-item-link-order'
import {
  nativeChatFileLinkBadge,
  nativeChatFileLinkKind
} from '#shared/native-chat/file-access/file-link-kind'
import { FileLinkTypeIcon } from '@/components/native-chat/links/FileLinkTypeCue'
import { BotAppBrandLogo } from '../../apps/BotAppBrandLogo'
import {
  botChatTreeWorkerOpen,
  botChatTreeWorkerRunning,
  WorkerStateIcon
} from '../../chat-tree/BotChatTreeWorkerRow'
import { resolveBotChatTreeWorkerExecutionHostId } from '../../work/orchestration-worker-workspace-label'
import { useWorkerStop, WorkerActivityDetails } from '../../work/WorkerActivityRow'
import type { BotItemFileContext } from '../opening/bot-item-file-open'
import { useBotItemFileContext } from './bot-item-link-context'
import { useBotItemLinkOpened } from './bot-item-link-opened'
import { BotItemChipButton as ChipButton } from './BotItemChipButton'
import { BotItemGitHubChip as GitHubChip } from './BotItemGitHubChip'
import { BotItemLinkRowList, useLinearTitle, useOpenBotItemFile, useOpenWeb } from './BotItemLinks'
import { useBotItemPrWorkspacesVisible } from './use-bot-item-live-pr'
import { ItemAutomationChip } from './ItemAutomationChip'
import { useBotItemOffline } from '../bot-item-offline-context'
import { useChipsThatFit } from './use-bot-item-chips-that-fit'

export function BotItemLinkChips({
  bot,
  links,
  chat,
  promoteFiles = false
}: {
  bot: Bot
  links: readonly BotItemLinkView[]
  /** The item's chat, as the overflow's worker rows name it. */
  chat: string
  /** Promote linked files ahead of settled workers and old URLs (e.g. completed items). */
  promoteFiles?: boolean
}): React.JSX.Element | null {
  // No links, no row, and nothing read for one.
  return links.length === 0 ? null : (
    <LinkChips bot={bot} links={links} chat={chat} promoteFiles={promoteFiles} />
  )
}

function LinkChips({
  bot,
  links,
  chat,
  promoteFiles
}: {
  bot: Bot
  links: readonly BotItemLinkView[]
  chat: string
  promoteFiles: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const [overflowOpen, setOverflowOpen] = useState(false)
  if (offline && overflowOpen) {
    setOverflowOpen(false)
  }
  // Chips for the newest page only: an item holds up to 1,000 links, and two lines show far fewer.
  const rows = useMemo(
    () => botItemLinkChipOrder(botItemLinkPage(links, BOT_ITEM_LINK_ROWS).rows, { promoteFiles }),
    [links, promoteFiles]
  )
  const total = useMemo(() => botItemLinkRows(links).length, [links])
  useBotItemPrWorkspacesVisible(rows)
  const fileContext = useBotItemFileContext(bot)
  const list = useRef<HTMLUListElement | null>(null)
  const overflow = useRef<HTMLDivElement | null>(null)
  const measured = useChipsThatFit(list, rows)
  const shown = measured ?? rows.length
  if (rows.length === 0) {
    return null
  }
  const rest = total - shown
  return (
    <div className="flex min-w-0 items-end gap-1">
      {/* Two lines tall, one in a short window; a chip past the last line is clipped, out of Tab and
          the accessibility tree, and "+N" lists it. Only a resize or a chip's own change measures again, never a scroll. */}
      <ul
        ref={list}
        aria-label={t('bots.items.view.links', 'Links')}
        className="relative flex max-h-[52px] min-w-0 flex-1 flex-wrap gap-1 overflow-hidden [@media(max-height:620px)]:max-h-6"
      >
        {rows.map((row, index) => (
          <li
            key={row.key}
            inert={index >= shown}
            aria-hidden={index >= shown || undefined}
            // A GitHub chip sits in its hover card's span, which has to shrink with the list too.
            className="flex min-w-0 max-w-full *:flex *:min-w-0"
          >
            <Chip
              bot={bot}
              chat={chat}
              row={row}
              fileContext={fileContext}
              visible={measured !== null && index < shown}
              offline={offline}
            />
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <Popover
          open={!offline && overflowOpen}
          onOpenChange={(next) => setOverflowOpen(!offline && next)}
        >
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              disabled={offline}
              aria-label={t('bots.items.view.moreLinks', '{{count}} more links', {
                count: rest
              })}
            >
              <span className="tabular-nums">+{rest}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-80"
            wheelScroll
            // The list takes focus, not its first row: a focused worker row opens its hover card over
            // the header. Tab goes on to the rows from here.
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              overflow.current?.focus()
            }}
          >
            <fieldset disabled={offline} className="contents">
              <div
                ref={overflow}
                tabIndex={-1}
                className="scrollbar-sleek max-h-60 overflow-y-auto p-1 outline-none"
              >
                <BotItemLinkRowList bot={bot} links={links} chat={chat} />
              </div>
            </fieldset>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  )
}

/** A worker, as its row in the full list offers it: open on click, its details card on hover or
 *  focus, and Stop beside its name while it runs. */
function WorkerChip({
  bot,
  chat,
  link,
  offline
}: {
  bot: Bot
  chat: string
  link: Extract<BotItemLinkRow, { kind: 'worker' }>['link']
  offline: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  const worker = botItemWorkerRow(link)
  const openWorker = botChatTreeWorkerOpen(bot, worker)
  const open =
    openWorker && onLinkOpened
      ? () => {
          openWorker()
          onLinkOpened()
        }
      : openWorker
  const canStop =
    botChatTreeWorkerRunning(worker) && Boolean(worker.dispatchId) && !botMemberReason(bot)
  const { stopping, stop } = useWorkerStop(worker.dispatchId ?? '', botTarget(bot), worker.title)
  return (
    <HoverCard openDelay={400} closeDelay={100}>
      <div className="flex h-6 min-w-0 max-w-60 items-center rounded-md border border-border bg-background text-xs text-foreground">
        <HoverCardTrigger asChild>
          <button
            type="button"
            disabled={!open}
            onClick={open}
            className="flex h-full min-w-0 items-center gap-1.5 rounded-md px-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:hover:bg-transparent"
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {worker.idle ? (
                <AgentStateDot state="idle" size="md" title={null} />
              ) : (
                <WorkerStateIcon state={worker.state} />
              )}
            </span>
            <span className="min-w-0 truncate">{worker.title}</span>
          </button>
        </HoverCardTrigger>
        {canStop ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('bots.activity.stopWorker', 'Stop {{value0}}', {
                  value0: worker.title
                })}
                disabled={stopping || offline}
                onClick={offline ? undefined : stop}
                className="mr-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <Square className="size-2.5 fill-current" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('bots.activity.stop', 'Stop')}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      <HoverCardContent side="bottom" align="start" variant="workspace-details">
        <WorkerActivityDetails
          title={worker.title}
          agent={worker.agent}
          summary={worker.summary}
          chat={chat}
          workspaceId={worker.worktreeId ?? null}
          workspaceExecutionHostId={resolveBotChatTreeWorkerExecutionHostId(worker, bot.hostId)}
        />
      </HoverCardContent>
    </HoverCard>
  )
}

function Chip({
  bot,
  chat,
  row,
  fileContext,
  visible,
  offline
}: {
  bot: Bot
  chat: string
  row: BotItemLinkRow
  fileContext: BotItemFileContext | undefined
  visible: boolean
  offline: boolean
}): React.JSX.Element {
  const t = useTranslate()
  switch (row.kind) {
    case 'worker':
      return <WorkerChip bot={bot} chat={chat} link={row.link} offline={offline} />
    case 'github':
      return <GitHubChip row={row} visible={visible} />
    case 'server-pr':
      return (
        <ChipButton
          icon={<GitPullRequest className="size-3.5 text-muted-foreground" />}
          label={t('bots.items.link.serverPr', 'PR not shown for server work yet')}
          disabled
        />
      )
    case 'web':
      return <WebChip row={row} />
    case 'file':
      return <FileChip row={row} fileContext={fileContext} />
    case 'automation':
      return <ItemAutomationChip bot={bot} row={row} />
  }
}

function WebChip({ row }: { row: Extract<BotItemLinkRow, { kind: 'web' }> }): React.JSX.Element {
  const linearTitle = useLinearTitle(row.linear)
  const openWeb = useOpenWeb()
  return (
    <ChipButton
      icon={
        row.brand ? (
          <BotAppBrandLogo app={{ id: row.brand }} size="xs" />
        ) : (
          <Link2 className="size-3.5 text-muted-foreground" />
        )
      }
      label={linearTitle ?? row.title}
      suffix={linearTitle ? row.title : null}
      tip={row.tip}
      onClick={(event) => openWeb(row.url, event)}
    />
  )
}

function FileChip({
  row,
  fileContext
}: {
  row: Extract<BotItemLinkRow, { kind: 'file' }>
  fileContext: BotItemFileContext | undefined
}): React.JSX.Element {
  const openFile = useOpenBotItemFile(fileContext)
  const kind = nativeChatFileLinkKind(row.path, { pathKind: 'literal' })
  return (
    <ChipButton
      icon={<FileLinkTypeIcon kind={kind} className="size-3.5 text-muted-foreground" />}
      label={row.name}
      suffix={nativeChatFileLinkBadge(kind)}
      tip={row.path}
      disabled={!fileContext}
      onClick={(event) => openFile(row.path, event)}
    />
  )
}
