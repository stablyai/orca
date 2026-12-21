// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../../../shared/terminal/input/terminal-word-separator'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

const fitSpy = vi.hoisted(() => ({
  safeFit: vi.fn(),
  safeFitAndThen: vi.fn((_pane: unknown, _reason: string, cb: () => void) => {
    cb()
  })
}))

// happy-dom has no canvas, so xterm cannot open; the pane's options still live on the real Terminal.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTerminal: () => {}
}))
import type * as PaneFitModule from '@/lib/pane-manager/terminal-fit/pane-fit'

vi.mock('@/lib/pane-manager/terminal-fit/pane-fit', async (importOriginal) => ({
  ...(await importOriginal<typeof PaneFitModule>()),
  safeFit: fitSpy.safeFit,
  safeFitAndThen: fitSpy.safeFitAndThen
}))

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { applyTerminalAppearance } = await import('./terminal-appearance')

let manager: InstanceType<typeof PaneManager>

beforeEach(() => {
  fitSpy.safeFit.mockClear()
  fitSpy.safeFitAndThen.mockClear()
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
    linkOpenHint: () => ''
  })
})

afterEach(() => {
  manager.destroy()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function applySettings(terminalWordSeparator: string | undefined): void {
  applyTerminalAppearance(
    manager,
    { ...getDefaultSettings('/home/user'), terminalWordSeparator },
    false,
    new Map(),
    'false',
    new Map(),
    new Map()
  )
}

it('gives open terminals a changed word separator setting', () => {
  const pane = manager.createInitialPane({ focus: false })

  applySettings(' /:')
  expect(pane.terminal.options.wordSeparator).toBe(' /:')

  applySettings(undefined)
  expect(pane.terminal.options.wordSeparator).toBe(TERMINAL_DEFAULT_WORD_SEPARATOR)
})

it('skips fit and PTY resize on color-only theme switches and refits on layout changes (#11517)', () => {
  const pane = manager.createInitialPane({ focus: false })
  const resize = vi.fn(() => true)
  const transport: PtyTransport = {
    connect: () => {},
    attach: () => {},
    disconnect: () => {},
    sendInput: () => false,
    sendInputImmediate: () => false,
    isConnected: () => true,
    getPtyId: () => 'pty-1',
    resize
  }
  const transports = new Map<number, PtyTransport>([[pane.id, transport]])
  const apply = (overrides: Partial<GlobalSettings>, targetPane?: typeof pane) => {
    applyTerminalAppearance(
      manager,
      { ...getDefaultSettings('/home/user'), ...overrides },
      true,
      transports,
      'false',
      new Map(),
      new Map(),
      targetPane
    )
  }

  // Initial targeted mount fits and sends initial PTY size.
  apply({}, pane)
  expect(fitSpy.safeFitAndThen).toHaveBeenCalledTimes(1)
  expect(resize).toHaveBeenCalledTimes(1)
  fitSpy.safeFitAndThen.mockClear()
  resize.mockClear()

  // First full pass settles the manager's layout baseline.
  apply({})
  fitSpy.safeFitAndThen.mockClear()
  resize.mockClear()

  // Pure color-only theme switch updates options.theme without fitting or resizing the PTY.
  const beforeBg = pane.terminal.options.theme?.background
  apply({ terminalColorOverrides: { background: '#112233' } })
  expect(pane.terminal.options.theme?.background).toBe('#112233')
  expect(pane.terminal.options.theme?.background).not.toBe(beforeBg)
  expect(fitSpy.safeFitAndThen).not.toHaveBeenCalled()
  expect(fitSpy.safeFit).not.toHaveBeenCalled()
  expect(resize).not.toHaveBeenCalled()

  // Changing a layout-affecting setting triggers a new fit.
  apply({
    terminalColorOverrides: { background: '#112233' },
    terminalPaddingX: 16
  })
  expect(fitSpy.safeFitAndThen).toHaveBeenCalledTimes(1)
})
