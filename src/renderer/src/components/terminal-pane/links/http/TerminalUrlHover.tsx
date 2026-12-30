import type { PaneLinkTooltip } from '@/lib/pane-manager/terminal-links/pane-link-tooltip'
import { Suspense, useEffect, useRef, useState } from 'react'
import type { ILink, Terminal } from '@xterm/xterm'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { focusPanePreservingOverlays } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { shouldSuppressTerminalModifierKeyboardEvent } from '../../input/keyboard/xterm-bypass-policy'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { resolveTerminalHttpLinkSourceOwner } from './terminal-http-link-source-owner'
import {
  terminalUrlHovers,
  type TerminalUrlPreview,
  type TerminalUrlTarget
} from '@/lib/pane-manager/terminal-links/terminal-url-hover'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

const TerminalUrlCard = lazy(() => import('./TerminalUrlCard'))

export function TerminalUrlHover({
  terminal,
  linkTooltip,
  paneId,
  worktreeId,
  paneTransportsRef
}: {
  terminal: Terminal
  linkTooltip: PaneLinkTooltip
  paneId: number
  worktreeId: string
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
}): React.ReactNode {
  const contentRef = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<TerminalUrlTarget | TerminalUrlPreview | null>(null)
  useEffect(() => {
    let openTimer: number | undefined
    let closeTimer: number | undefined
    let current: { controller: AbortController; href: string; range: ILink['range'] } | undefined
    let overCard = false
    let opened = false
    const cancelClose = () => {
      window.clearTimeout(closeTimer)
      closeTimer = undefined
    }
    const clearHover = () => {
      window.clearTimeout(openTimer)
      cancelClose()
      current?.controller.abort()
      current = undefined
      overCard = false
      opened = false
    }
    const dismiss = () => {
      clearHover()
      setPreview(null)
    }
    const dismissFromScrollOrResize = () => {
      const pane = terminal.element?.closest<HTMLElement>('.pane[data-active-pane]')
      // Removing a focused card drops focus to <body>, losing whatever is typed next.
      if (pane && contentRef.current?.matches(':focus-within')) {
        focusPanePreservingOverlays({ container: pane, terminal })
      }
      dismiss()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldSuppressTerminalModifierKeyboardEvent(event)) {
        return
      }
      const content = contentRef.current
      const target = event.target
      const tab = event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey
      if (content && target instanceof Node) {
        const inside = content.contains(target)
        if (inside && !tab && event.key !== 'Escape') {
          return
        }
        // Radix removes hover card controls from the tab order. Leave shell completion
        // alone unless this terminal's card has a control or something to scroll.
        if (tab && !event.shiftKey && (target === content || terminal.element?.contains(target))) {
          const button = content.querySelector<HTMLButtonElement>('button:enabled')
          const destination =
            button ?? (content.scrollHeight > content.clientHeight ? content : null)
          if (destination && destination !== target) {
            event.preventDefault()
            event.stopPropagation()
            cancelClose()
            destination.focus({ preventScroll: true })
            return
          }
        }
        if (inside) {
          event.preventDefault()
          event.stopPropagation()
          terminal.focus()
        }
      }
      dismiss()
    }
    const resolveTarget = (href: string): TerminalUrlTarget | null => {
      const transport = paneTransportsRef.current.get(paneId)
      const owner = resolveTerminalHttpLinkSourceOwner(transport)
      if (!transport || owner.kind === 'unknown') {
        return null
      }
      return {
        href,
        hostId:
          owner.kind === 'runtime'
            ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
            : getConnectionExecutionHostId(owner.kind === 'ssh' ? owner.connectionId : null),
        runtimeEnvironmentId: owner.kind === 'runtime' ? owner.runtimeEnvironmentId : null
      }
    }
    terminalUrlHovers.set(terminal, {
      hover(event, href, range) {
        // Moving focus into the card redraws xterm, replaying the last hover.
        if (contentRef.current?.matches(':focus-within')) {
          return
        }
        // A repaint sends leave then replays the last hover. Preserve the original open delay.
        if (
          !event.currentTarget &&
          current?.href === href &&
          current.range.start.x === range.start.x &&
          current.range.start.y === range.start.y &&
          current.range.end.x === range.end.x &&
          current.range.end.y === range.end.y
        ) {
          cancelClose()
          if (!opened) {
            setPreview(resolveTarget(href))
          }
          return
        }
        dismiss()
        // Only a live move can start a new preview.
        if (
          !event.currentTarget ||
          event.type !== 'mousemove' ||
          event.buttons !== 0 ||
          event.sourceCapabilities?.firesTouchEvents ||
          !/^https?:\/\//i.test(href)
        ) {
          return
        }
        current = { controller: new AbortController(), href, range }
        const { signal } = current.controller
        terminal.element?.addEventListener('pointerdown', dismiss, { signal, capture: true })
        const scroll = terminal.onScroll(dismissFromScrollOrResize)
        signal.addEventListener('abort', () => scroll.dispose())
        window.addEventListener('blur', dismiss, { signal })
        window.addEventListener('resize', dismissFromScrollOrResize, { signal })
        window.addEventListener('keydown', onKeyDown, { signal, capture: true })
        setPreview(resolveTarget(href))
        const { clientX } = event
        openTimer = window.setTimeout(() => {
          if (closeTimer !== undefined) {
            dismiss()
            return
          }
          const screen = terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
          const target = resolveTarget(href)
          if (!target || !screen?.height || !terminal.rows) {
            dismiss()
            return
          }
          // All providers report one-based buffer rows, including the web links addon.
          const { viewportY } = terminal.buffer.active
          const first = Math.max(0, range.start.y - 1 - viewportY)
          const end = Math.min(terminal.rows, range.end.y - viewportY)
          if (end <= first) {
            dismiss()
            return
          }
          const rowHeight = screen.height / terminal.rows
          opened = true
          setPreview({
            ...target,
            contentRef,
            left: clientX,
            top: screen.top + first * rowHeight,
            height: (end - first) * rowHeight,
            dismiss,
            keepOpen: () => {
              overCard = true
              cancelClose()
            }
          })
        }, 350)
      },
      leave() {
        // React pointer enter can precede xterm's mouse leave on a direct move to the card.
        if (!current || overCard || contentRef.current?.matches(':focus-within')) {
          return
        }
        cancelClose()
        if (!opened) {
          // Stop early loading now; a repaint's replayed hover starts it again.
          setPreview(null)
        }
        // Give the pointer time to cross the gap to the card.
        closeTimer = window.setTimeout(dismiss, 120)
      }
    })
    return () => {
      terminalUrlHovers.delete(terminal)
      clearHover()
    }
  }, [terminal, paneId, paneTransportsRef])

  return preview ? (
    <Suspense fallback={null}>
      <TerminalUrlCard preview={preview} linkTooltip={linkTooltip} worktreeId={worktreeId} />
    </Suspense>
  ) : null
}
