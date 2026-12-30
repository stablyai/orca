import { useMemo, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { toast } from 'sonner'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useWorkspaceChatSplitEntries } from '@/components/native-chat/workspace-split/use-workspace-chat-split-entries'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { openBotWorkspace } from '@/lib/bot-catalog'
import { readBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotPairedServerAsk,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import {
  botPreviewFacts,
  botPreviewSignal,
  rankBotsForPreview,
  type BotPreviewSignal
} from '../../../../../../shared/bots/sidebar/bot-collapsed-preview'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { openBotHomePanelFromSidebar } from './BotRow'
import { botHostDownText } from './BotRowActivityLine'
import { BotRowContextMenuContent } from './BotRowContextMenu'
import { botErrorMessage } from '../../core/bot-presentation'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import {
  BotPreviewEdge,
  BotPreviewSplitMark,
  BotPreviewWorkingRing
} from './bot-preview-indicators'
import type { BotHomeWorkersEntry } from '../ordering/use-bot-sidebar-arrangement'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFaceStart,
  PREVIEW_TRACK_HEIGHT,
  useBotPreviewScroll
} from './use-bot-preview-scroll'

const EMPTY_WORKER_STATUSES: readonly WorktreeStatus[] = []

const HOST_DOWN_MARKS = { offline: 'o', connecting: 'c', full: 'f' } as const

function botHostDownOfMark(mark: string | undefined): BotHostDown {
  return mark === 'o' ? 'offline' : mark === 'c' ? 'connecting' : mark === 'f' ? 'full' : null
}

export function useBotPreviewFacts(
  rows: { bot: Bot; home: FolderWorkspace }[],
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
) {
  // Per row: 'a' for a live, unpaused bot with Needs you items, 'p' for one whose paired server asks,
  // 'o'/'c'/'f' for an offline/connecting/full host. Only 'a' marks the folded faces; the others rank the list.
  const readHostMarks = (): string =>
    rows
      .map(({ bot }) => {
        const down = readBotHostDown(bot.hostId)
        if (down) {
          return HOST_DOWN_MARKS[down]
        }
        if (bot.paused || readBotHostState(bot.hostId) !== 'live') {
          return '-'
        }
        return (readBotItemsNeedingOwner(bot) ?? 0) > 0
          ? 'a'
          : readBotPairedServerAsk(bot)
            ? 'p'
            : '-'
      })
      .join('')
  const hostMarks = useSyncExternalStore(subscribeToBotChanges, readHostMarks, readHostMarks)
  return useMemo(
    () =>
      rows.map(({ bot, home }, index) => {
        const entry = homeWorkersByHostIdentity.get(getFolderWorkspaceHostIdentity(home))
        const mark = hostMarks[index]
        const facts = botPreviewFacts({
          own: entry?.own ?? 'inactive',
          workspaces: entry?.workerStatuses ?? EMPTY_WORKER_STATUSES,
          homeUnread: home.isUnread,
          paused: bot.paused
        })
        const attention = facts.attention || mark === 'a'
        // Agent Activity ranks what the row shows: a down host's cached marks rank as quiet.
        const hostDown = botHostDownOfMark(mark)
        const sortSignal: BotPreviewSignal = hostDown
          ? null
          : mark === 'p'
            ? 'attention'
            : botPreviewSignal({ ...facts, attention })
        return { ...facts, bot, home, attention, sortSignal, hostDown }
      }),
    [rows, homeWorkersByHostIdentity, hostMarks]
  )
}

type BotPreviewFact = ReturnType<typeof useBotPreviewFacts>[number]
type BotPreviewFaceRing = 'attention' | 'working' | null

function botPreviewFaceRing(fact: BotPreviewFact): BotPreviewFaceRing {
  if (botPreviewSignal(fact) === 'attention') {
    return 'attention'
  }
  // A down host's status is its last known one, so it must not spin.
  return !fact.hostDown && (fact.status === 'working' || fact.status === 'monitoring')
    ? 'working'
    : null
}

function botPreviewLabel(fact: BotPreviewFact, t: Translate, inSplit?: boolean): string {
  const ring = botPreviewFaceRing(fact)
  const status = fact.hostDown
    ? botHostDownText(t, fact.hostDown)
    : ring === 'attention'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : ring === 'working'
        ? t('sidebar.cardSlot.working', 'Working')
        : fact.paused
          ? t('bots.row.paused', 'Paused')
          : t('bots.row.idle', 'Idle')
  return [
    fact.bot.name,
    status,
    ...(fact.unread && !fact.hostDown ? [t('bots.chats.unread', 'Unread')] : []),
    ...(inSplit ? [t('workspaceChatSplit.visibleLabel', 'Chat visible in split view')] : [])
  ].join(' · ')
}

function botPreviewFaceClassName(
  fact: BotPreviewFact,
  ring: BotPreviewFaceRing,
  isCurrent: boolean
): string {
  return cn(
    FACE_CLASS_NAME,
    fact.hostDown ? 'opacity-60' : null,
    ring === 'attention' || ring === 'working'
      ? cn(
          ring === 'attention' ? ATTENTION_RING_CLASS_NAME : RING_GAP_CLASS_NAME,
          isCurrent
            ? 'after:[--gap:var(--color-sidebar-foreground)]'
            : 'after:[--gap:var(--color-worktree-sidebar)]'
        )
      : isCurrent
        ? 'ring-sidebar-foreground'
        : 'ring-sidebar hover:ring-sidebar-ring'
  )
}

// Each face is its own target, spread apart and still under the pointer; the header around them still folds.
const FACE_CLASS_NAME =
  'pointer-events-auto absolute top-1 size-5 shrink-0 cursor-pointer rounded-full ring-2 outline-none focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid'

// The gap sits inside the face so a 1.5px ring adds only 1.5px per side: neighbors 4px apart stay 1px clear.
const RING_GAP_CLASS_NAME =
  'ring-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--gap)]'
const ATTENTION_RING_CLASS_NAME =
  'ring-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--gap),0_0_0_1.5px_var(--color-status-warning-text)]'

export function BotCollapsedPreview({
  facts,
  pinned,
  onOpenBot,
  onRenameBot
}: {
  facts: BotPreviewFact[]
  /** Pinned rows in the open list's order; group chats among them have no face. */
  pinned?: readonly { id: string }[]
  onOpenBot: () => void
  onRenameBot: (entryKey: string) => void
}) {
  const t = useTranslate()
  const { entries } = useWorkspaceChatSplitEntries()
  const activeChat = useAppStore(
    useShallow((state) => {
      const tab = selectFrontTab(state)
      return tab?.contentType === 'agent-session'
        ? { workspaceId: tab.worktreeId, hostId: structuredAgentSessionOwnerForTab(state, tab) }
        : null
    })
  )
  const [openCardKey, setOpenCardKey] = useState<string | null>(null)
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null)
  const [focusedFace, setFocusedFace] = useState<{ key: string; keyboard: boolean } | null>(null)
  const focusedKey = focusedFace?.key ?? null
  const { ordered, indexByKey } = useMemo(() => {
    const factByKey = new Map(facts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
    const pinnedFacts = pinned?.flatMap(({ id }) => factByKey.get(id) ?? []) ?? []
    const ordered = rankBotsForPreview(facts, pinnedFacts).map((fact) => ({
      fact,
      key: botSidebarEntryKey(fact.bot),
      signal: botPreviewSignal(fact)
    }))
    const indexByKey = new Map(ordered.map(({ key }, index) => [key, index]))
    return { ordered, indexByKey }
  }, [facts, pinned])
  const currentIndex = useMemo(() => {
    if (!activeChat) {
      return undefined
    }
    const index = ordered.findIndex(
      ({ fact: { bot } }) =>
        activeChat.workspaceId === folderWorkspaceKey(bot.folderWorkspaceId) &&
        activeChat.hostId === bot.hostId
    )
    return index === -1 ? undefined : index
  }, [activeChat, ordered])
  const {
    previewRef,
    trackRef,
    trackWidth,
    totalWidth,
    overflow,
    before,
    after,
    firstVisible,
    endVisible,
    syncWindow,
    revealAvatar,
    pageBots
  } = useBotPreviewScroll(
    ordered.length,
    currentIndex === undefined
      ? undefined
      : { key: ordered[currentIndex]!.key, index: currentIndex }
  )
  const renderedIndexes =
    endVisible > firstVisible
      ? extractPinnedVirtualRange(
          {
            startIndex: firstVisible,
            endIndex: endVisible - 1,
            overscan: 1,
            count: ordered.length
          },
          [
            focusedKey === null ? undefined : indexByKey.get(focusedKey),
            openMenuKey === null ? undefined : indexByKey.get(openMenuKey)
          ]
        )
      : []
  if (openCardKey !== null && !indexByKey.has(openCardKey)) {
    setOpenCardKey(null)
  }
  if (openMenuKey !== null && !indexByKey.has(openMenuKey)) {
    setOpenMenuKey(null)
  }
  if (focusedKey !== null && !indexByKey.has(focusedKey)) {
    setFocusedFace(null)
  }
  const openChat = (bot: Bot): void => {
    setOpenCardKey(null)
    void openBotWorkspace(bot)
      .then((opened) => {
        if (opened) {
          onOpenBot()
        }
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const openHomePanel = (bot: Bot): void => {
    setOpenCardKey(null)
    openBotHomePanelFromSidebar(bot, onOpenBot)
  }
  const page = (direction: -1 | 1, keyboard: boolean): void => {
    if (pageBots(direction, keyboard) && keyboard) {
      previewRef.current?.parentElement
        ?.querySelector<HTMLButtonElement>('[data-sidebar-section-fold="bots"]')
        ?.focus({ preventScroll: true })
    }
  }
  return (
    <span
      ref={previewRef}
      className={cn(
        'pointer-events-none isolate flex min-w-0 flex-1 items-center pr-1 pl-0.5',
        overflow ? 'justify-start' : 'justify-center'
      )}
      data-bot-preview=""
    >
      <span
        className="relative min-w-0"
        style={{ width: trackWidth, height: PREVIEW_TRACK_HEIGHT }}
      >
        <BotPreviewEdge
          direction={-1}
          signals={ordered.slice(0, before).map(({ signal }) => signal)}
          onPage={page}
        />
        <span
          ref={trackRef}
          className="scrollbar-none relative block size-full overflow-x-auto"
          data-bot-preview-track=""
          onScroll={syncWindow}
        >
          <span className="relative block h-full" style={{ width: totalWidth }}>
            {renderedIndexes.map((index) => {
              const { fact, key } = ordered[index]!
              const ring = botPreviewFaceRing(fact)
              const isCurrent = index === currentIndex
              const workspaceId = folderWorkspaceKey(fact.home.id)
              const inSplit = entries?.some(
                (pane) =>
                  pane.isActive && pane.worktreeId === workspaceId && pane.owner === fact.bot.hostId
              )
              const cardOpen = key === openCardKey && openMenuKey === null
              return (
                <ContextMenu
                  key={key}
                  onOpenChange={(open) => {
                    setOpenMenuKey(open ? key : (current) => (current === key ? null : current))
                    if (open) {
                      setOpenCardKey(null)
                    }
                  }}
                >
                  <ActivityThreadHoverCardRoot
                    open={cardOpen}
                    enabled={openMenuKey === null}
                    onOpenChange={(open) =>
                      setOpenCardKey(
                        open ? key : (currentKey) => (currentKey === key ? null : currentKey)
                      )
                    }
                    pointerOpenMode={openCardKey === null ? 'rest' : 'immediate'}
                    closeDelay={120}
                    trigger={
                      <ContextMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={botPreviewLabel(fact, t, inSplit)}
                          aria-current={isCurrent || undefined}
                          className={botPreviewFaceClassName(fact, ring, isCurrent)}
                          style={{ left: botPreviewFaceStart(index) }}
                          onFocus={(event) => {
                            const keyboard = event.currentTarget.matches(':focus-visible')
                            setFocusedFace({ key, keyboard })
                            if (keyboard) {
                              revealAvatar(index)
                            }
                          }}
                          onBlur={() => setFocusedFace(null)}
                          onClick={() => openChat(fact.bot)}
                          onContextMenu={() => setOpenCardKey(null)}
                        >
                          <BotAvatar bot={fact.bot} className="size-5 rounded-full text-2xs" />
                          {inSplit && index >= before && index < ordered.length - after && (
                            <BotPreviewSplitMark workspaceId={workspaceId} />
                          )}
                          {ring === 'working' ? <BotPreviewWorkingRing /> : null}
                        </button>
                      </ContextMenuTrigger>
                    }
                  >
                    {cardOpen ? (
                      <HoverCardContent
                        side="top"
                        sideOffset={8}
                        collisionPadding={8}
                        variant="workspace-details"
                        motion="none"
                        className="max-h-(--radix-hover-card-content-available-height)"
                      >
                        <CollapsedBotHoverDetails
                          fact={fact}
                          showHostOnFocus={focusedFace?.key === key && focusedFace.keyboard}
                          onOpenHome={() => openHomePanel(fact.bot)}
                        />
                      </HoverCardContent>
                    ) : null}
                  </ActivityThreadHoverCardRoot>
                  <BotRowContextMenuContent
                    bot={fact.bot}
                    home={fact.home}
                    onRename={() => onRenameBot(key)}
                  />
                </ContextMenu>
              )
            })}
          </span>
        </span>
        <BotPreviewEdge
          direction={1}
          signals={ordered.slice(ordered.length - after).map(({ signal }) => signal)}
          onPage={page}
        />
      </span>
    </span>
  )
}

function CollapsedBotHoverDetails({
  fact,
  showHostOnFocus,
  onOpenHome
}: {
  fact: BotPreviewFact
  showHostOnFocus: boolean
  onOpenHome: () => void
}) {
  const details = useBotRowDetails(fact.bot, fact.home)
  return (
    <BotHoverDetails
      bot={fact.bot}
      details={details}
      showHostOnFocus={showHostOnFocus}
      onOpenHome={onOpenHome}
    />
  )
}
