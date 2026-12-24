// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../../../shared/terminal/input/terminal-word-separator'

// happy-dom has no canvas, so xterm cannot open; the pane's options still live on the real Terminal.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTerminal: () => {}
}))

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { applyTerminalAppearance } = await import('./terminal-appearance')

let manager: InstanceType<typeof PaneManager>

beforeEach(() => {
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
  applyTerminalAppearance(manager, {
    settings: { ...getDefaultSettings('/home/user'), terminalWordSeparator },
    systemPrefersDark: false,
    paneTransports: new Map(),
    effectiveMacOptionAsAlt: 'false',
    paneMode2031: new Map(),
    paneLastThemeMode: new Map()
  })
}

it('gives open terminals a changed word separator setting', () => {
  const pane = manager.createInitialPane({ focus: false })

  applySettings(' /:')
  expect(pane.terminal.options.wordSeparator).toBe(' /:')

  applySettings(undefined)
  expect(pane.terminal.options.wordSeparator).toBe(TERMINAL_DEFAULT_WORD_SEPARATOR)
})
