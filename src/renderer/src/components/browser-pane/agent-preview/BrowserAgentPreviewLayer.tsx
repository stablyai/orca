import { useEffect, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { activateBrowserPagePaletteResult } from '@/lib/browser/palette/browser-page-palette-activation'
import { BrowserAgentPreviewCard } from './BrowserAgentPreviewCard'
import {
  browserAgentPreviewActions,
  hasBrowserAgentPreviewCard,
  useBrowserAgentPreview
} from './browser-agent-preview-store'
import { useBrowserAgentPreviewFrame } from './use-browser-agent-preview-frame'
import { useBrowserAgentPreviewAnchor } from './use-browser-agent-preview-anchor'
import {
  PREVIEW_MAX_VISIBLE,
  isPreviewCardBusy,
  previewDeckPosition,
  type PreviewCard
} from './browser-agent-preview-deck'

const CARD_WIDTH = 416
const HEADER_HEIGHT = 32
/** Viewport inset (p-1.5) top and bottom. */
const VIEWPORT_INSET = 12
const VIEWPORT_HEIGHT = Math.round(((CARD_WIDTH - VIEWPORT_INSET) * 10) / 16)
/** Back cards peek up and to the left, as a fanned deck in the bottom-right corner. */
const DECK_STEP_X = 14
const DECK_STEP_Y = 26

function compactHost(url: string): string {
  try {
    const parsed = new URL(url)
    if (!parsed.hostname) {
      return ''
    }
    const host = parsed.hostname.startsWith('www.') ? parsed.hostname.slice(4) : parsed.hostname
    const path = parsed.pathname.length > 1 ? parsed.pathname : ''
    return path.length > 18 ? `${host}${path.slice(0, 18)}…` : `${host}${path}`
  } catch {
    return ''
  }
}

/** A label read once per workspace, not live state, so the card holds no store-wide subscription. */
function readWorktreeName(worktreeId: string | null): string | null {
  return worktreeId
    ? (useAppStore.getState().getKnownWorktreeById(worktreeId)?.displayName ?? null)
    : null
}

function openPreviewPage(pageId: string): void {
  const state = useAppStore.getState()
  const page = findPage(state.browserPagesByWorkspace, pageId)
  if (!page) {
    return
  }
  const worktree = state.getKnownWorktreeById(page.worktreeId)
  const activation = activateBrowserPagePaletteResult({
    pageId,
    workspaceId: page.workspaceId,
    worktreeId: page.worktreeId,
    ...(worktree?.hostId ? { executionHostId: worktree.hostId } : {})
  })
  if (activation.status === 'activated') {
    requestBrowserFocus({ pageId: activation.pageId, target: activation.focusTarget })
  }
}

function DeckCard({
  card,
  depth,
  total,
  now,
  pinned,
  collapsed,
  position,
  onHeaderPointerDown
}: {
  card: PreviewCard
  position: string | null
  depth: number
  total: number
  now: number
  pinned: boolean
  collapsed: boolean
  onHeaderPointerDown: (event: React.PointerEvent<HTMLElement>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const page = useAppStoreKey('browserPagesByWorkspace', (pages) => findPage(pages, card.pageId))
  const worktreeId = page?.worktreeId ?? null
  const worktreeName = useMemo(() => readWorktreeName(worktreeId), [worktreeId])
  const front = depth === 0
  const busy = isPreviewCardBusy(card, now)
  const frame = useBrowserAgentPreviewFrame(
    card.pageId,
    front && !collapsed && card.active && page !== null,
    busy,
    CARD_WIDTH,
    hasBrowserAgentPreviewCard
  )
  // A closed page leaves the deck with its cached still.
  useEffect(() => {
    if (!page) {
      browserAgentPreviewActions.forget(card.pageId)
    }
  }, [page, card.pageId])
  if (!page) {
    return null
  }
  const host = compactHost(page.url)
  return (
    <div
      className="absolute right-0 bottom-0 w-full motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out"
      style={{
        transform: `translate(${-DECK_STEP_X * depth}px, ${-DECK_STEP_Y * depth}px)`,
        zIndex: total - depth
      }}
    >
      <BrowserAgentPreviewCard
        title={page.title || host || t('browser.agentPreview.untitled', 'Agent browsing')}
        host={page.title ? host : ''}
        worktreeName={worktreeName}
        frame={frame}
        busy={busy}
        front={front}
        pinned={pinned}
        collapsed={collapsed}
        position={position}
        viewportHeight={VIEWPORT_HEIGHT}
        onHeaderPointerDown={onHeaderPointerDown}
        onBringToFront={() => browserAgentPreviewActions.bringToFront(card.pageId)}
        onCycle={browserAgentPreviewActions.cycle}
        onOpen={() => openPreviewPage(card.pageId)}
        onTogglePinned={browserAgentPreviewActions.togglePinned}
        onToggleCollapsed={browserAgentPreviewActions.toggleCollapsed}
        onClose={() => browserAgentPreviewActions.dismiss(card.pageId)}
      />
    </div>
  )
}

/** Floating, draggable deck of live stills of the pages agents drive while the person looks elsewhere. */
export default function BrowserAgentPreviewLayer(): React.JSX.Element | null {
  const { deck, shown, now } = useBrowserAgentPreview()
  const visible = shown.slice(-PREVIEW_MAX_VISIBLE)
  const depthSpan = Math.max(0, visible.length - 1)
  const cardHeight = deck.collapsed
    ? HEADER_HEIGHT
    : HEADER_HEIGHT + VIEWPORT_HEIGHT + VIEWPORT_INSET
  const { anchor, dragging, beginDrag } = useBrowserAgentPreviewAnchor(
    CARD_WIDTH + DECK_STEP_X * depthSpan,
    cardHeight + DECK_STEP_Y * depthSpan
  )
  if (visible.length === 0) {
    return null
  }
  return (
    <div
      className={cn('pointer-events-none fixed z-[47]', dragging && 'select-none')}
      style={{ right: anchor.right, bottom: anchor.bottom, width: CARD_WIDTH, height: cardHeight }}
    >
      {visible.map((card, index) => (
        <div key={card.pageId} className="pointer-events-auto">
          <DeckCard
            card={card}
            depth={visible.length - 1 - index}
            total={visible.length}
            now={now}
            pinned={deck.pinned}
            collapsed={deck.collapsed}
            position={previewDeckPosition(shown)}
            onHeaderPointerDown={(event) => beginDrag(event)}
          />
        </div>
      ))}
    </div>
  )
}
