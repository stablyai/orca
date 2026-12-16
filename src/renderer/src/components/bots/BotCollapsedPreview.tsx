import { useMemo, useState, useSyncExternalStore } from 'react'
import { Columns2 } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { toast } from 'sonner'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  createWorkspaceChatSplitSelector,
  useWorkspaceChatSplitStore
} from '@/components/native-chat/workspace-split/workspace-chat-split'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { openBotWorkspace } from '@/lib/bot-catalog'
import { isBotHostDown } from '@/lib/bot-host-views'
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
} from '../../../../shared/bots/bot-collapsed-preview'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { BotAvatar } from './BotAvatar'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { openBotHomePanelFromSidebar } from './BotRow'
import { BotRowContextMenuContent } from './BotRowContextMenu'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotPreviewEdge, BotPreviewPip } from './bot-preview-indicators'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFaceStart,
  PREVIEW_TRACK_HEIGHT,
  useBotPreviewScroll
} from './use-bot-preview-scroll'

const EMPTY_WORKER_STATUSES: readonly WorktreeStatus[] = []

export function useBotPreviewFacts(
  rows: { bot: Bot; home: FolderWorkspace }[],
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
) {
  // Per row: 'a' for a live, unpaused bot with Needs you items, 'p' for one whose paired server asks,
  // 'd' for an offline or connecting host. Only 'a' marks the folded faces; the others rank the list.
  const readHostMarks = (): string =>
    rows
      .map(({ bot }) => {
        if (isBotHostDown(bot.hostId)) {
          return 'd'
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
        const sortSignal: BotPreviewSignal =
          mark === 'd'
            ? null
            : mark === 'p'
              ? 'attention'
              : botPreviewSignal({ ...facts, attention })
        return { ...facts, bot, home, attention, sortSignal }
      }),
    [rows, homeWorkersByHostIdentity, hostMarks]
  )
}

type Facts = ReturnType<typeof useBotPreviewFacts>[number]
function label(fact: Facts, t: Translate): string {
  const status =
    botPreviewSignal(fact) === 'attention'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : fact.status === 'working' || fact.status === 'monitoring'
        ? t('sidebar.cardSlot.working', 'Working')
        : fact.paused
          ? t('bots.row.paused', 'Paused')
          : t('bots.row.idle', 'Idle')
  return [fact.bot.name, status, ...(fact.unread ? [t('bots.chats.unread', 'Unread')] : [])].join(
    ' · '
  )
}

// Each face is its own target, spread apart and still under the pointer; the header around them still folds.
const FACE_CLASS_NAME =
  'pointer-events-auto absolute top-1 size-5 shrink-0 cursor-pointer rounded-full ring-2 outline-none focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid'

// The gap sits inside the face so the ring adds only 1.5px per side: neighbors 4px apart stay 1px clear.
const ATTENTION_RING_CLASS_NAME =
  'ring-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--gap),0_0_0_1.5px_var(--color-status-warning-text)]'

export function BotCollapsedPreview({
  facts,
  onOpenBot,
  onRenameBot
}: {
  facts: Facts[]
  onOpenBot: () => void
  onRenameBot: (entryKey: string) => void
}) {
  const t = useTranslate()
  const split = useWorkspaceChatSplitStore((state) => state.split)
  const ownership = useWindowOwnershipSnapshot()
  const selectEntries = useMemo(
    () => createWorkspaceChatSplitSelector(split, ownership),
    [split, ownership]
  )
  const entries = useAppStore(selectEntries)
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
  const { ordered, indexByKey, attentionCount } = useMemo(() => {
    const ordered = rankBotsForPreview(facts).map((fact) => ({
      fact,
      key: botSidebarEntryKey(fact.bot),
      signal: botPreviewSignal(fact)
    }))
    const indexByKey = new Map(ordered.map(({ key }, index) => [key, index]))
    const firstWithoutAttention = ordered.findIndex(({ signal }) => signal !== 'attention')
    return {
      ordered,
      indexByKey,
      attentionCount: firstWithoutAttention === -1 ? ordered.length : firstWithoutAttention
    }
  }, [facts])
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
    firstFull,
    endFull,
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
          count={before}
          attention={Math.min(before, attentionCount)}
          signal={ordered[0]?.signal ?? null}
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
              const { fact, key, signal } = ordered[index]!
              const isCurrent = index === currentIndex
              const workspaceId = folderWorkspaceKey(fact.home.id)
              const inSplit = entries?.some(
                (pane) =>
                  pane.isActive && pane.worktreeId === workspaceId && pane.owner === fact.bot.hostId
              )
              const name = label(fact, t)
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
                          aria-label={
                            inSplit
                              ? `${name} · ${t('workspaceChatSplit.visibleLabel', 'Chat visible in split view')}`
                              : name
                          }
                          aria-current={isCurrent || undefined}
                          className={cn(
                            FACE_CLASS_NAME,
                            signal === 'attention'
                              ? cn(
                                  ATTENTION_RING_CLASS_NAME,
                                  isCurrent
                                    ? 'after:[--gap:var(--color-sidebar-foreground)]'
                                    : 'after:[--gap:var(--color-worktree-sidebar)]'
                                )
                              : isCurrent
                                ? 'ring-sidebar-foreground'
                                : 'ring-sidebar hover:ring-sidebar-ring'
                          )}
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
                          {inSplit && index >= firstFull && index < endFull && (
                            <span
                              aria-hidden="true"
                              data-workspace-chat-split-visible={workspaceId}
                              className="pointer-events-none absolute -top-1 -left-1 z-10 grid size-3 place-items-center rounded-full bg-sidebar-foreground text-sidebar"
                            >
                              <Columns2 className="size-2.5" />
                            </span>
                          )}
                          {index >= firstFull && index < endFull ? (
                            <BotPreviewPip signal={signal} />
                          ) : null}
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
          count={after}
          attention={Math.max(0, attentionCount - (ordered.length - after))}
          signal={ordered[ordered.length - after]?.signal ?? null}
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
  fact: Facts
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
