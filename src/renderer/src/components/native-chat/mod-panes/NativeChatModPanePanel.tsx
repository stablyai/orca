import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PanelRightClose, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatModPaneResizeHandle } from './NativeChatModPaneResizeHandle'
import { NativeChatModPaneTree } from './NativeChatModPaneTree'
import { MOD_CELL_HEIGHT, MOD_CELL_WIDTH, modCellStyle } from './mod-pane-tree-style'
import { pressModHotkey } from './native-chat-mod-hotkey'
import { ModClientHostContext } from './clients/mod-client-host-context'
import { readModPaneTree } from '#shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModPaneNode } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import type { NativeChatModPanes } from './use-native-chat-mod-panes'
import {
  NativeChatModPanesContext,
  NativeChatModSitesContext,
  NativeChatModStatusContext
} from './native-chat-mod-panes-context'

const RESIZE_SETTLE_MS = 150

type DrawnPane = { tree: ModPaneNode | null; hashes: Record<string, string>; failed: boolean }

type Cells = { columns: number; rows: number; monoWidth: number; monoHeight: number }

/** The panel's body in cells, which the agent lays its tree out in, and the monospace ones
 *  `<Box mono>` counts in. */
function useModPaneCells(
  body: React.RefObject<HTMLDivElement | null>,
  probe: React.RefObject<HTMLSpanElement | null>
): Cells | null {
  const [cells, setCells] = useState<Cells | null>(null)
  useLayoutEffect(() => {
    const element = body.current
    const sample = probe.current
    if (!element || !sample) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const measure = (): void => {
      const monoWidth = sample.getBoundingClientRect().width / 10 || MOD_CELL_WIDTH
      const monoHeight = sample.offsetHeight || MOD_CELL_HEIGHT
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(element)
      const width =
        element.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight)
      const height =
        element.clientHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom)
      const columns = Math.max(1, Math.min(1000, Math.floor(width / MOD_CELL_WIDTH)))
      const rows = Math.max(1, Math.min(1000, Math.floor(height / MOD_CELL_HEIGHT)))
      setCells((current) =>
        current?.columns === columns &&
        current.rows === rows &&
        current.monoWidth === monoWidth &&
        current.monoHeight === monoHeight
          ? current
          : { columns, rows, monoWidth, monoHeight }
      )
    }
    measure()
    const observer = new ResizeObserver(() => {
      if (timer) {
        clearTimeout(timer)
      }
      timer = setTimeout(measure, RESIZE_SETTLE_MS)
    })
    observer.observe(element)
    // The chat's code font or size may change while the panel keeps its own.
    observer.observe(sample)
    return () => {
      observer.disconnect()
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [body, probe])
  return cells
}

function NativeChatModPaneBody({
  paneId,
  panes
}: {
  paneId: string
  panes: NativeChatModPanes
}): React.JSX.Element {
  const t = useTranslate()
  const body = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const cells = useModPaneCells(body, probe)
  const { act, revisionOf } = panes
  const revision = revisionOf(paneId)
  const [drawn, setDrawn] = useState<DrawnPane | null>(null)
  const columns = cells?.columns
  // Height alone redraws nothing, as on Claude Code's own surfaces; each draw still sends it.
  const rows = useRef(1)
  const measuredRows = cells?.rows
  // Before the draw below, which reads it in the same commit.
  useEffect(() => {
    if (measuredRows !== undefined) {
      rows.current = measuredRows
    }
  }, [measuredRows])
  useEffect(() => {
    if (columns === undefined) {
      return
    }
    let current = true
    void act({ action: 'render', paneId, columns, rows: rows.current }).then((result) => {
      if (!current) {
        return
      }
      setDrawn((previous) =>
        result.status === 'ok'
          ? {
              tree: readModPaneTree(result.tree),
              hashes: result.clientModules ?? {},
              failed: false
            }
          : { tree: previous?.tree ?? null, hashes: previous?.hashes ?? {}, failed: true }
      )
    })
    return () => {
      current = false
    }
  }, [act, columns, paneId, revision])
  const hashes = drawn?.hashes
  const clientHost = useMemo(
    () => (hashes ? { component: 'Pane' as const, instanceId: paneId, hashes, act } : null),
    [act, hashes, paneId]
  )
  return (
    <div
      ref={body}
      className="scrollbar-sleek relative min-h-0 flex-1 overflow-y-auto px-3 py-2"
      style={cells ? modCellStyle({ width: cells.monoWidth, height: cells.monoHeight }) : undefined}
    >
      <span
        ref={probe}
        aria-hidden
        className="pointer-events-none invisible absolute top-0 left-0 font-mono text-chat-code whitespace-pre"
      >
        0000000000
      </span>
      {drawn?.failed ? (
        <p className="mb-2 text-xs text-chat-foreground-faint">
          {t('components.native-chat.modPanes.drawFailed', 'This pane could not be drawn.')}
        </p>
      ) : null}
      {drawn?.tree ? (
        <ModClientHostContext value={clientHost}>
          <NativeChatModPaneTree tree={drawn.tree} paneId={paneId} act={act} />
        </ModClientHostContext>
      ) : null}
    </div>
  )
}

// The person is typing, or a modal (a subagent sheet over this chat) holds the keyboard: the panel
// sits outside its Tab trap.
function keyboardTaken(panel: HTMLElement): boolean {
  const active = document.activeElement
  const modal = '[aria-modal="true"]'
  return (
    (active instanceof HTMLElement &&
      (active.isContentEditable ||
        active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.closest(modal) !== null)) ||
    (panel.closest('[data-native-chat-root]')?.querySelector(modal) ?? null) !== null
  )
}

/** Mod panes beside the transcript: one tab per pane, the shown one drawn below. */
function NativeChatModPanePanel({
  panes
}: {
  panes: NativeChatModPanes
}): React.JSX.Element | null {
  const t = useTranslate()
  const panel = useRef<HTMLElement>(null)
  const { roster, act, focusRequest, hidden, setHidden, active } = panes
  const shownId = roster.shownId ?? roster.panes[0]?.id ?? null
  const open = !hidden && shownId !== null
  // Claude Code honours a pane's ask for the keyboard only while nothing else holds it; else it
  // stays shown without the keyboard.
  useEffect(() => {
    if (focusRequest === null) {
      return
    }
    const target = panel.current
    const honoured = open && active && target !== null && !keyboardTaken(target)
    if (honoured) {
      target.focus({ preventScroll: true })
    }
    void act({ action: 'focus', paneId: honoured ? focusRequest : null })
  }, [act, active, focusRequest, open])
  if (!open) {
    return null
  }
  const hideLabel = t('components.native-chat.modPanes.hide', 'Hide plugin panes')
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={t('components.native-chat.modPanes.label', 'Plugin panes')}
      data-native-chat-mod-panes
      // While a pane holds the keyboard, typing stays with it rather than moving to the composer.
      data-native-chat-typing-redirect-ignore="true"
      className="relative flex h-full w-[min(24rem,45cqw)] max-w-[calc(100cqw-320px)] min-w-[224px] shrink-0 flex-col border-l border-border bg-chat-pane pt-(--orca-pane-title-height) focus:outline-none @max-[544px]:h-2/5 @max-[544px]:w-full! @max-[544px]:max-w-none @max-[544px]:border-t @max-[544px]:border-l-0 @max-[544px]:pt-0"
      onKeyDown={pressModHotkey}
      onFocus={(event) => {
        if (event.target === event.currentTarget || roster.focusedId === shownId) {
          return
        }
        void act({ action: 'focus', paneId: shownId })
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        // Only the chat taking the keyboard back hands it to the composer; a menu's portal does not.
        const toChat =
          next instanceof Element &&
          !event.currentTarget.contains(next) &&
          next.closest('[data-native-chat-root]') !== null
        if (toChat && roster.focusedId !== null) {
          void act({ action: 'focus', paneId: null })
        }
      }}
    >
      <NativeChatModPaneResizeHandle />
      <div className="flex min-w-0 items-center gap-1 border-b border-border px-2">
        {/* Room below the row for the line tabs' underline, which the sideways scroll would clip. */}
        <div className="scrollbar-sleek min-w-0 flex-1 overflow-x-auto overflow-y-hidden pt-1 pb-1.5">
          <Tabs value={shownId} onValueChange={(paneId) => void act({ action: 'show', paneId })}>
            <TabsList variant="line" size="sm">
              {roster.panes.map((pane) => (
                <div key={pane.id} className="flex min-w-0 shrink-0 items-center">
                  <TabsTrigger value={pane.id} className="max-w-40">
                    <span className="truncate">{pane.title}</span>
                  </TabsTrigger>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('components.native-chat.modPanes.close', 'Close {{title}}', {
                      title: pane.title
                    })}
                    onClick={() => void act({ action: 'close', paneId: pane.id })}
                  >
                    <X />
                  </Button>
                </div>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={hideLabel}
              onClick={() => setHidden(true)}
            >
              <PanelRightClose />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {hideLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <NativeChatModPaneBody key={shownId} paneId={shownId} panes={panes} />
    </aside>
  )
}

/** A chat screen's body beside its mod panes; the header reads them for its panel toggle. */
export function NativeChatModPaneLayout({
  panes,
  children
}: {
  panes: NativeChatModPanes
  children: React.ReactNode
}): React.JSX.Element {
  // Not positioned: the screen's absolute header and sheets still place against the chat root.
  return (
    <NativeChatModPanesContext value={panes}>
      <NativeChatModSitesContext value={panes.sites}>
        <NativeChatModStatusContext value={panes.status}>
          {/* 544px holds the chat's 320 and the panel's 224; a narrower chat puts the panel below. */}
          <div className="flex min-h-0 flex-1 @max-[544px]:flex-col">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
            <NativeChatModPanePanel panes={panes} />
          </div>
        </NativeChatModStatusContext>
      </NativeChatModSitesContext>
    </NativeChatModPanesContext>
  )
}
