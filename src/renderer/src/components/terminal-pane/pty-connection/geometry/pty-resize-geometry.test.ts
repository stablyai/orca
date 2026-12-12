import { afterEach, expect, it, vi } from 'vitest'
import { setFitOverride } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { installPtyResizeGeometry } from './pty-resize-geometry'
import { initializePaneGeometry, readPaneSize } from './read-pane-size'

afterEach(() => {
  setFitOverride('pty-local', 'desktop-fit', 0, 0)
  vi.unstubAllGlobals()
})

it('does not report the 2x1 fit clamp of a display:none pane held at mobile-fit', () => {
  const reportGeometry = vi.fn()
  vi.stubGlobal('window', { api: { pty: { reportGeometry } } })
  vi.stubGlobal('Element', class {})
  let observePane = (): void => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        observePane = callback
      }
      observe(): void {}
    }
  )
  let frame = (): void => {}
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frame = callback
    return 1
  })
  const observeFrame = (): void => {
    observePane()
    frame()
  }
  setFitOverride('pty-local', 'mobile-fit', 42, 30)

  let box = { width: 1200, height: 800 }
  let proposed = { cols: 130, rows: 44 }
  const container = Object.assign(new Element(), { getBoundingClientRect: () => box })
  const draft = {
    disposed: false,
    deps: { isVisibleRef: { current: true } },
    pane: {
      container,
      fitAddon: { proposeDimensions: () => proposed },
      terminal: { cols: 42, rows: 30 }
    },
    transport: { getPtyId: () => 'pty-local' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observed-geometry path only touches these members.
  const session = draft as unknown as ConnectPanePtySession
  session.readPaneSize = () => readPaneSize(session)
  initializePaneGeometry(session)
  installPtyResizeGeometry(session)

  observeFrame()
  expect(reportGeometry).toHaveBeenLastCalledWith('pty-local', 130, 44)

  // Hiding the worktree collapses the pane to 0x0 and the fit addon clamps its proposal to 2x1.
  box = { width: 0, height: 0 }
  proposed = { cols: 2, rows: 1 }
  observeFrame()
  expect(reportGeometry).toHaveBeenCalledTimes(1)
  expect(session.lastObservedDesktopGrid).toEqual({ cols: 130, rows: 44 })

  // A visible pane narrower than the fit floor still reports.
  box = { width: 40, height: 800 }
  proposed = { cols: 3, rows: 49 }
  observeFrame()
  expect(reportGeometry).toHaveBeenLastCalledWith('pty-local', 3, 49)
})
