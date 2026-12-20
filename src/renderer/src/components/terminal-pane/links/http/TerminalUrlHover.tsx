import { Suspense, useEffect, useState } from 'react'
import type { Terminal } from '@xterm/xterm'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { resolveTerminalHttpLinkSourceOwner } from './terminal-http-link-source-owner'
import { terminalUrlHovers, type TerminalUrlPreview } from './terminal-url-hover'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

const TerminalUrlCard = lazy(() => import('./TerminalUrlCard'))

export function TerminalUrlHover({
  terminal,
  paneId,
  worktreeId,
  paneTransportsRef
}: {
  terminal: Terminal
  paneId: number
  worktreeId: string
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
}): React.ReactNode {
  const [preview, setPreview] = useState<TerminalUrlPreview | null>(null)
  useEffect(() => {
    let timer: number | undefined
    let current: AbortController | undefined
    let overCard = false
    const cancelTimer = () => window.clearTimeout(timer)
    const dismiss = () => {
      cancelTimer()
      current?.abort()
      current = undefined
      overCard = false
      setPreview(null)
    }
    terminalUrlHovers.set(terminal, {
      hover(event, href, range) {
        dismiss()
        // xterm replays its last event after output changes. Only a live move signals intent.
        if (
          !event.currentTarget ||
          event.type !== 'mousemove' ||
          event.buttons !== 0 ||
          event.sourceCapabilities?.firesTouchEvents ||
          !/^https?:\/\//i.test(href)
        ) {
          return
        }
        current = new AbortController()
        const { signal } = current
        terminal.element?.addEventListener('pointerdown', dismiss, { signal, capture: true })
        const scroll = terminal.onScroll(dismiss)
        signal.addEventListener('abort', () => scroll.dispose())
        window.addEventListener('blur', dismiss, { signal })
        window.addEventListener('resize', dismiss, { signal })
        window.addEventListener('keydown', dismiss, { signal, capture: true })
        const { clientX } = event
        timer = window.setTimeout(() => {
          const screen = terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
          const transport = paneTransportsRef.current.get(paneId)
          const owner = resolveTerminalHttpLinkSourceOwner(transport)
          if (!transport || !screen?.height || !terminal.rows || owner.kind === 'unknown') {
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
          setPreview({
            href,
            left: clientX,
            top: screen.top + first * rowHeight,
            height: (end - first) * rowHeight,
            hostId:
              owner.kind === 'runtime'
                ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
                : getConnectionExecutionHostId(owner.kind === 'ssh' ? owner.connectionId : null),
            runtimeEnvironmentId: owner.kind === 'runtime' ? owner.runtimeEnvironmentId : null,
            dismiss,
            keepOpen: () => {
              overCard = true
              cancelTimer()
            }
          })
        }, 350)
      },
      leave() {
        // React pointer enter can precede xterm's mouse leave on a direct move to the card.
        if (!current || overCard) {
          return
        }
        cancelTimer()
        // Give the pointer time to cross the gap to the card.
        timer = window.setTimeout(dismiss, 120)
      }
    })
    return () => {
      terminalUrlHovers.delete(terminal)
      cancelTimer()
      current?.abort()
    }
  }, [terminal, paneId, paneTransportsRef])

  return preview ? (
    <Suspense fallback={null}>
      <TerminalUrlCard preview={preview} worktreeId={worktreeId} />
    </Suspense>
  ) : null
}
