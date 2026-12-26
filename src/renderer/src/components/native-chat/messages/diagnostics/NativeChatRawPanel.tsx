import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Braces } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatDockTranscript } from '../../pane/dock/NativeChatDock'
import {
  geometryOf,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX
} from '../../viewport/scroll/native-chat-autoscroll'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'

const FOLD_LINES = 16
const FOLD_CHARS = 1600

// shortcut: in memory for the app session only; persist it when people ask for it after a restart.
const openTabs = new Set<string>()
// The reply that a {} link asked the tab's panel to mark. A new object for each click.
const focusedTabs = new Map<string, { messageId: string }>()
// The {} clicks that already moved keyboard focus; a panel that comes back must not take it again.
const focusTaken = new WeakSet<object>()
// The journal row ids of each open chat, so a {} link redraws only when its own answer changes.
const tabItemIds = new Map<string, ReadonlySet<string>>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** The header toggle and the panel read one open state per chat tab. */
export function useNativeChatRawPanel(tabId: string): { open: boolean; toggle: () => void } {
  const open = useSyncExternalStore(subscribe, () => openTabs.has(tabId))
  const toggle = (): void => {
    if (open) {
      openTabs.delete(tabId)
      focusedTabs.delete(tabId)
    } else {
      openTabs.add(tabId)
    }
    notify()
  }
  return { open, toggle }
}

/** A reply's raw entries: the rows of its turn except the sent messages. Outside a turn, its own row. */
function replyEntries(
  items: readonly AgentJournalRenderItem[],
  messageId: string
): ReadonlySet<string> {
  const scope = items.find((item) => item.itemId === messageId)?.turnScope
  if (scope?.kind !== 'turn') {
    return new Set([messageId])
  }
  return new Set(
    items.flatMap((item) =>
      item.itemId === scope.turnItemId ||
      (item.turnScope?.kind === 'turn' &&
        item.turnScope.turnItemId === scope.turnItemId &&
        !(item.body.kind === 'message' && item.body.role === 'user'))
        ? [item.itemId]
        : []
    )
  )
}

function showsReply(tabId: string, messageId: string): boolean {
  return openTabs.has(tabId) && focusedTabs.get(tabId)?.messageId === messageId
}

/** Opens the tab's panel at the reply. Closes it when it already shows that reply. */
function toggleReply(tabId: string, messageId: string): void {
  if (showsReply(tabId, messageId)) {
    openTabs.delete(tabId)
    focusedTabs.delete(tabId)
  } else {
    openTabs.add(tabId)
    focusedTabs.set(tabId, { messageId })
  }
  notify()
}

const NativeChatRawLinkContext = createContext<string | undefined>(undefined)

/** The {} action under a reply. It shows only for a reply that has raw entries. */
export function NativeChatRawLink({ messageId }: { messageId: string }): React.JSX.Element | null {
  const t = useTranslate()
  const tabId = useContext(NativeChatRawLinkContext)
  const shown = useSyncExternalStore(
    subscribe,
    () => tabId !== undefined && showsReply(tabId, messageId)
  )
  const has = useSyncExternalStore(
    subscribe,
    () => tabId !== undefined && (tabItemIds.get(tabId)?.has(messageId) ?? false)
  )
  if (tabId === undefined || !has) {
    return null
  }
  const label = shown
    ? t('components.native-chat.rawPanel.hideReply', 'Hide raw messages for this reply')
    : t('components.native-chat.rawPanel.showReply', 'Show raw messages for this reply')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={label}
          aria-expanded={shown}
          onClick={() => toggleReply(tabId, messageId)}
        >
          <Braces className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

type SentBlocks = Extract<AgentJournalItemBody, { kind: 'message' }>['blocks']

/** Claude's dispatch: images go first, then the non-empty text blocks joined by one newline. */
function sentParts(blocks: SentBlocks): { images: { key: string; name: string }[]; text: string } {
  const images: { key: string; name: string }[] = []
  const texts: string[] = []
  // The record never reorders, so a block's place is its stable key.
  for (const [place, block] of blocks.entries()) {
    if (block.type === 'image-ref') {
      images.push({ key: `block-${place}`, name: block.path ?? block.url ?? block.alt ?? '' })
    } else if (block.type === 'text' && block.text.length > 0) {
      texts.push(block.text)
    }
  }
  return { images, text: texts.join('\n') }
}

function foldedText(text: string): string | null {
  const lines = text.split('\n')
  if (lines.length <= FOLD_LINES && text.length <= FOLD_CHARS) {
    return null
  }
  return `${lines.slice(0, FOLD_LINES).join('\n').slice(0, FOLD_CHARS)}…`
}

const RawEntry = memo(
  function RawEntry({
    item,
    marked
  }: {
    item: AgentJournalRenderItem
    marked: boolean
  }): React.JSX.Element {
    const t = useTranslate()
    const intlLocale = useIntlLocale()
    const [expanded, setExpanded] = useState(false)
    const { body } = item
    const sent = body.kind === 'message' && body.role === 'user'
    const parts = sent ? sentParts(body.blocks) : null
    const text = parts ? parts.text : JSON.stringify(body, null, 2)
    const folded = foldedText(text)
    const time = new Date(item.observedAt)
    return (
      <li
        data-current={marked || undefined}
        aria-current={marked || undefined}
        className={cn('flex flex-col gap-1', marked && 'rounded-md bg-accent')}
      >
        <div className="flex items-center gap-2 text-chat-foreground-faint">
          <time dateTime={time.toISOString()}>
            {time.toLocaleTimeString(intlLocale, { hour12: false })}
          </time>
          <span className={sent ? 'font-medium text-chat-foreground-strong' : undefined}>
            {sent
              ? t('components.native-chat.rawPanel.sent', 'Message to agent')
              : body.kind === 'message'
                ? `${body.kind} · ${body.role}`
                : body.kind}
          </span>
          {item.shortened ? (
            <span>{t('components.native-chat.rawPanel.shortened', 'shortened by the host')}</span>
          ) : null}
        </div>
        {parts && parts.images.length > 0 ? (
          <ul className="text-chat-foreground-faint">
            {parts.images.map((image) => (
              <li key={image.key}>
                {t('components.native-chat.rawPanel.image', 'Image:')} {image.name}
              </li>
            ))}
          </ul>
        ) : null}
        <pre className="whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-2 text-foreground">
          {folded !== null && !expanded ? folded : text}
        </pre>
        {folded !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="self-end"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? t('components.native-chat.rawPanel.showLess', 'Show less')
              : t('components.native-chat.rawPanel.showMore', 'Show more')}
          </Button>
        ) : null}
      </li>
    )
  },
  // Journal rows change only with a new revision.
  (before, after) =>
    before.item.itemId === after.item.itemId &&
    before.item.revision === after.item.revision &&
    before.marked === after.marked
)

/** Read only: the journal rows the chat already holds, with no live announcements. */
export function NativeChatRawPanel({
  items,
  focus,
  clearing
}: {
  items: readonly AgentJournalRenderItem[]
  /** The reply to mark and scroll to. */
  focus?: { messageId: string }
  /** A /clear hides these rows with the transcript's. */
  clearing: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const ordered = items.toSorted(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
  const scrollRef = useRef<HTMLElement>(null)
  // Open at the newest entry, and follow new ones until the reader scrolls up.
  const followingRef = useRef(true)
  // Where the focus effect's own scroll landed; its scroll event must not start the follow again.
  const markedTopRef = useRef<number | null>(null)
  const shownFocusRef = useRef<object>(undefined)
  useLayoutEffect(() => {
    const panel = scrollRef.current
    if (panel && followingRef.current) {
      panel.scrollTop = panel.scrollHeight
    }
  }, [items])
  const marked = useMemo(
    () => (focus ? replyEntries(items, focus.messageId) : new Set<string>()),
    [items, focus]
  )
  // A marked reply stops the follow. A scroll back to the end starts it again.
  // The panel takes focus, so a screen reader names it and Space pages it.
  useLayoutEffect(() => {
    const panel = scrollRef.current
    // Once per click: a chat shown again reruns this effect, and the reader may have moved on.
    if (focus && panel && shownFocusRef.current !== focus) {
      shownFocusRef.current = focus
      followingRef.current = false
      if (!focusTaken.has(focus)) {
        focusTaken.add(focus)
        panel.focus({ preventScroll: true })
      }
      panel.querySelector('[data-current]')?.scrollIntoView({ block: 'start' })
      markedTopRef.current = panel.scrollTop
    }
  }, [focus])
  return (
    <section
      ref={scrollRef}
      onScroll={(event) => {
        const panel = event.currentTarget
        const marked = markedTopRef.current === panel.scrollTop
        markedTopRef.current = null
        if (!marked) {
          followingRef.current = isNearBottom(geometryOf(panel), NATIVE_CHAT_FOLLOW_REARM_PX)
        }
      }}
      data-native-chat-raw-panel
      data-clearing={clearing}
      inert={clearing}
      tabIndex={0}
      aria-label={t('components.native-chat.rawPanel.label', 'Raw messages')}
      className="scrollbar-sleek w-2/5 max-w-2xl shrink-0 overflow-auto border-l border-border p-2 font-mono text-xs transition-opacity duration-150 ease-out data-[clearing=true]:opacity-0"
    >
      <ol className="flex flex-col gap-3">
        {ordered.map((item) => (
          <RawEntry key={item.itemId} item={item} marked={marked.has(item.itemId)} />
        ))}
      </ol>
    </section>
  )
}

/** The chat body, and the raw panel beside it while it is open. Its replies get {} links. */
export function NativeChatRawFrame({
  tabId,
  items,
  clearing = false,
  enabled = true,
  children
}: {
  tabId: string
  items: readonly AgentJournalRenderItem[]
  clearing?: boolean
  /** False where the pane has no title bar, so no toggle: then no {} links and no panel. */
  enabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { open } = useNativeChatRawPanel(tabId)
  const focus = useSyncExternalStore(subscribe, () => focusedTabs.get(tabId))
  // Before paint, so a new reply shows its {} link in the same frame.
  useLayoutEffect(() => {
    tabItemIds.set(tabId, new Set(items.map((item) => item.itemId)))
    notify()
    return () => {
      tabItemIds.delete(tabId)
    }
  }, [tabId, items])
  return (
    <div className="flex min-h-0 flex-1">
      <NativeChatRawLinkContext.Provider value={enabled ? tabId : undefined}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </NativeChatRawLinkContext.Provider>
      {enabled && open ? (
        <NativeChatRawPanel key={tabId} items={items} focus={focus} clearing={clearing} />
      ) : null}
    </div>
  )
}

/** The chat's dock transcript with the raw panel beside it. A pane without a title bar gets neither. */
export function NativeChatRawDockTranscript({
  pane,
  clear,
  children
}: {
  pane: Pick<NativeChatStructuredViewProps, 'tabId' | 'groupId' | 'contextMenuActions'>
  clear: { rows: readonly AgentJournalRenderItem[]; clearing: boolean }
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatDockTranscript>
      <NativeChatRawFrame
        tabId={pane.tabId}
        items={clear.rows}
        clearing={clear.clearing}
        // The title bar's own condition, in nativeChatPaneHeader.
        enabled={Boolean(pane.groupId) && !pane.contextMenuActions}
      >
        {children}
      </NativeChatRawFrame>
    </NativeChatDockTranscript>
  )
}
