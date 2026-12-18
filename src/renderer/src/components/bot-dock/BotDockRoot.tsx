// The Bot Dock: each bot's picture with the state the Bots sidebar shows (a spinner while it works,
// a ring when it needs you, a dot for an unread reply, dimmed when paused). Hovering the card widens
// it from the screen edge to name each bot and its state, and opens what a waiting bot asks under
// it, to answer in one click; clicking a bot opens it in Orca.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { wornBotOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import {
  BOT_DOCK_ASK_WIDTH,
  BOT_DOCK_COLLAPSED_WIDTH,
  BOT_DOCK_EXPANDED_WIDTH,
  botDockCollapsedHeight,
  botDockPictureKey,
  type BotDockBot,
  type BotDockPictures,
  type BotDockSide,
  type BotDockSnapshot
} from '../../../../shared/bots/bot-dock-snapshot'
import { BotAvatarTile } from '../bots/BotAvatar'
import { useBotMascotLayers } from '../bots/bot-mascot-look'
import { BotDockAskPanel, useBotDockSentAsks } from './BotDockAskPanel'

const EMPTY_SNAPSHOT: BotDockSnapshot = { bots: [] }
const NO_PICTURES: BotDockPictures = {}

function stateText(bot: BotDockBot, t: Translate): string {
  switch (bot.signal) {
    case 'attention':
      return t('sidebar.cardSlot.needsYou', 'Needs you')
    case 'unread':
      return t('bots.chats.unread', 'Unread')
    case 'working':
      return t('sidebar.cardSlot.working', 'Working')
    case null:
      return bot.paused ? t('bots.row.paused', 'Paused') : t('bots.row.idle', 'Idle')
  }
}

function DockFace({
  bot,
  picture
}: {
  bot: BotDockBot
  picture: string | null
}): React.JSX.Element {
  const parsed = parseBotAvatar(bot.avatar)
  const mascot = useBotMascotLayers(
    parsed?.kind === 'mascot' ? parsed.id : null,
    bot.avatarColor,
    wornBotOutfit(bot.avatarOutfit)
  )
  const src = mascot?.src ?? (parsed?.kind === 'upload' ? picture : null)
  return (
    <span className="relative flex size-8 shrink-0">
      <BotAvatarTile
        src={src}
        outfit={mascot?.outfit ?? null}
        fallback={botFallback(bot)}
        className={cn(
          'size-8 rounded-lg text-sm',
          bot.signal === 'attention' &&
            'ring-2 ring-status-warning-text ring-offset-1 ring-offset-popover'
        )}
      />
      {bot.signal === 'working' ? (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-popover"
        >
          <AgentWorkingSpinner size={10} />
        </span>
      ) : null}
      {bot.signal === 'unread' ? (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-popover bg-unread"
        />
      ) : null}
    </span>
  )
}

function DockBot({
  bot,
  picture,
  expanded,
  side,
  sentAsks,
  onSent
}: {
  bot: BotDockBot
  picture: string | null
  expanded: boolean
  side: BotDockSide
  sentAsks: ReadonlySet<string>
  onSent: (askId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = stateText(bot, t)
  const asking = expanded && bot.ask !== null
  return (
    // A bot that asks something is drawn as its own block, so its question reads as its own and
    // never as the next bot's. The block's 4px padding and 1px border sit in a matching negative
    // margin, so its picture stays in line with the others.
    <div
      className={cn(
        'flex shrink-0 flex-col gap-1',
        asking && '-mx-[5px] rounded-xl border border-border bg-accent/40 p-1'
      )}
    >
      <button
        type="button"
        aria-label={t('components.botDock.open', 'Open {{bot}} · {{state}}', {
          bot: bot.name,
          state
        })}
        onClick={() => void window.api.botDock?.openBot({ hostId: bot.hostId, id: bot.id })}
        className={cn(
          'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg outline-none hover:bg-accent hover:text-accent-foreground hover:[--muted-foreground:var(--accent-foreground)] focus-visible:ring-2 focus-visible:ring-ring',
          side === 'right' ? 'flex-row-reverse text-right' : 'text-left',
          bot.paused && 'opacity-55'
        )}
      >
        <DockFace bot={bot} picture={picture} />
        {/* Always laid out, so widening the card reveals it without moving the pictures. */}
        <span
          className={cn(
            'min-w-0 flex-1 transition-opacity duration-150 ease-out motion-reduce:transition-none',
            expanded ? 'opacity-100' : 'opacity-0'
          )}
        >
          <span className="block truncate text-xs leading-4 font-medium">{bot.name}</span>
          <span className="block truncate text-2xs leading-4 text-muted-foreground">{state}</span>
        </span>
      </button>
      {expanded && bot.ask ? (
        <BotDockAskPanel
          key={bot.ask.id}
          bot={bot}
          ask={bot.ask}
          sending={sentAsks.has(bot.ask.id)}
          onSent={onSent}
        />
      ) : null}
    </div>
  )
}

/** The card's 9px padding and 1px border, above and below its list. */
const CARD_CHROME_HEIGHT = 20

function subscribeToResize(listener: () => void): () => void {
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}

const readWindowHeight = (): number => window.innerHeight

export function BotDockRoot(): React.JSX.Element {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<BotDockSnapshot>(EMPTY_SNAPSHOT)
  const [pictures, setPictures] = useState<BotDockPictures>(NO_PICTURES)
  const [expanded, setExpanded] = useState(false)
  const [sentAsks, markSent] = useBotDockSentAsks()
  const side = useAppStoreKey('settings', (settings) =>
    settings?.botDockSide === 'left' ? 'left' : 'right'
  )
  useEffect(() => {
    const api = window.api.botDock
    if (!api) {
      return
    }
    const offSnapshot = api.onSnapshot(setSnapshot)
    const offPictures = api.onPictures(setPictures)
    void api.requestSnapshot()
    return () => {
      offSnapshot()
      offPictures()
    }
  }, [])
  const hover = (next: boolean): void => {
    setExpanded(next)
    void window.api.botDock?.setExpanded(next)
  }
  const windowHeight = useSyncExternalStore(subscribeToResize, readWindowHeight)
  // The bots and their open questions, measured so the card knows how much room it needs.
  const listRef = useRef<HTMLDivElement | null>(null)
  const [listHeight, setListHeight] = useState(0)
  useLayoutEffect(() => {
    const node = listRef.current
    if (!node) {
      return
    }
    const measure = (): void => setListHeight(node.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // The card keeps the place it has folded, centered in the window, and an open question grows it
  // downward, so the pictures stay under the pointer. Only a question too long for the room below
  // moves it up, and one taller than the window scrolls inside it.
  const foldedTop = Math.max(0, (windowHeight - botDockCollapsedHeight(snapshot.bots.length)) / 2)
  const top = Math.max(0, Math.min(foldedTop, windowHeight - listHeight - CARD_CHROME_HEIGHT))
  return (
    // Only the card is painted; outside it the window lets clicks through to the app behind it.
    <div className="relative h-screen w-screen">
      <nav
        aria-label={t('components.botDock.label', 'Bot Dock')}
        onPointerEnter={() => hover(true)}
        onPointerLeave={() => hover(false)}
        style={{
          top,
          maxHeight: windowHeight - top,
          width: !expanded
            ? BOT_DOCK_COLLAPSED_WIDTH
            : snapshot.bots.some((bot) => bot.ask)
              ? BOT_DOCK_ASK_WIDTH
              : BOT_DOCK_EXPANDED_WIDTH
        }}
        className={cn(
          'absolute flex flex-col scrollbar-sleek overflow-x-hidden overflow-y-auto rounded-2xl border border-border bg-popover p-[9px] text-popover-foreground transition-[width] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
          side === 'right' ? 'right-0' : 'left-0'
        )}
      >
        <div ref={listRef} className="flex flex-col gap-2">
          {snapshot.bots.map((bot) => (
            <DockBot
              key={`${bot.hostId}/${bot.id}`}
              bot={bot}
              picture={pictures[botDockPictureKey(bot)] ?? null}
              expanded={expanded}
              side={side}
              sentAsks={sentAsks}
              onSent={markSent}
            />
          ))}
        </div>
      </nav>
    </div>
  )
}
