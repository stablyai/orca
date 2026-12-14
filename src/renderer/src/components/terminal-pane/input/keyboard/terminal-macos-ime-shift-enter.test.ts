// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { installTerminalImeCompositionRoute } from '../ime/terminal-ime-composition-route'
import { nextEventLoop, openKittyPane } from '../terminal-pane-input-test-harness'
import { createTerminalKeyboardEventHandlers } from './terminal-keyboard-event-handlers'
import { createTerminalKeyboardRuntime } from './terminal-keyboard-runtime'

const KITTY_SHIFT_ENTER = '\x1b[13;2u'
const PRESS_TIME = 1000
const ELECTRON_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'
const SAFARI_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function openMacTerminal(
  userAgent = ELECTRON_MAC_UA
): Promise<{ sent: string[]; textarea: HTMLTextAreaElement }> {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const { sent, textarea, terminal } = await openKittyPane()
  const pane = { id: 1, leafId: 'leaf-1', terminal }
  const transport = {
    getPtyId: () => 'pty-1',
    sendInput: (data: string) => {
      sent.push(data)
      return true
    }
  }
  const kittyModes = new TerminalKittyKeyboardModeTracker()
  kittyModes.scan('\x1b[>7u')
  const route = installTerminalImeCompositionRoute({
    terminalElement: terminal.element,
    terminal,
    capturedTransport: transport,
    getCurrentTransport: () => transport
  })
  const refs: Pick<
    Parameters<typeof createTerminalKeyboardEventHandlers>[0],
    'managerRef' | 'paneTransportsRef'
  > = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only resolve this one pane and send through this transport.
    managerRef: {
      current: { getPanes: () => [pane], getActivePane: () => pane, setActivePane: () => {} }
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the captured sender only reads getPtyId and sendInput.
    paneTransportsRef: { current: new Map([[1, transport]]) } as never
  }
  const deps = {
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    isActive: true,
    keyboardScopeRef: { current: null },
    ...refs,
    panePtyBindingsRef: { current: new Map() },
    paneCwdRef: { current: new Map() },
    fallbackCwd: '/',
    expandedPaneIdRef: { current: null },
    setExpandedPane: vi.fn(),
    restoreExpandedLayout: vi.fn(),
    refreshPaneSizes: vi.fn(),
    persistLayoutSnapshot: vi.fn(),
    toggleExpandPane: vi.fn(),
    setSearchOpen: vi.fn(),
    focusSearchInput: vi.fn(),
    onSearchSelectedText: vi.fn(),
    onRequestClosePane: vi.fn(),
    onClearPaneScrollback: vi.fn(),
    onSetTitle: vi.fn(),
    onClearPaneTitle: vi.fn(),
    searchOpenRef: { current: false },
    searchStateRef: { current: { query: '', caseSensitive: false, regex: false } },
    macOptionAsAltRef: { current: 'false' as const },
    paneKittyKeyboardModesRef: { current: new Map([[1, kittyModes]]) },
    terminalShortcutPolicy: 'orca-first' as const
  }
  const runtime = createTerminalKeyboardRuntime({
    ...deps,
    isMac: true,
    isWindows: false,
    shortcutPlatform: 'darwin'
  })
  const { onKeyDown, onKeyUp } = createTerminalKeyboardEventHandlers({
    ...deps,
    ...runtime,
    isWindows: false,
    shortcutPlatform: 'darwin',
    getKeyboardSplitTelemetrySource: () => 'keyboard'
  })
  window.addEventListener('keydown', onKeyDown, { capture: true })
  window.addEventListener('keyup', onKeyUp, { capture: true })
  disposers.push(() => {
    route.dispose()
    terminal.dispose()
    window.removeEventListener('keydown', onKeyDown, { capture: true })
    window.removeEventListener('keyup', onKeyUp, { capture: true })
  })
  return { sent, textarea }
}

function dispatchComposition(
  textarea: HTMLTextAreaElement,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data = ''
): void {
  const event = new CompositionEvent(type, { bubbles: true })
  // happy-dom ignores CompositionEventInit.data, but Chromium supplies it.
  Object.defineProperty(event, 'data', { value: data })
  textarea.dispatchEvent(event)
}

function dispatchShiftEnter(
  textarea: HTMLTextAreaElement,
  type: 'keydown' | 'keyup',
  keyCode: number,
  isComposing: boolean,
  timeStamp: number
): void {
  const event = new KeyboardEvent(type, {
    key: 'Enter',
    code: 'Enter',
    shiftKey: true,
    isComposing,
    bubbles: true,
    cancelable: true
  })
  // happy-dom drops keyCode from KeyboardEventInit, and Chromium copies the native timestamp.
  Object.defineProperty(event, 'keyCode', { value: keyCode })
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  textarea.dispatchEvent(event)
}

/** Chromium Cocoa: a composing key goes out as a 229 keydown, then the commit; only if the IME also
 * passed the key through does it send a balancing keyup and the real keydown (crbug.com/48161). */
async function pressShiftEnterWhileComposing(
  textarea: HTMLTextAreaElement,
  committed: string,
  imePassesEnterThrough: boolean
): Promise<void> {
  dispatchComposition(textarea, 'compositionstart')
  dispatchComposition(textarea, 'compositionupdate', committed)
  textarea.value = committed
  await nextEventLoop()

  dispatchShiftEnter(textarea, 'keydown', 229, true, PRESS_TIME)
  dispatchComposition(textarea, 'compositionend', committed)
  if (imePassesEnterThrough) {
    dispatchShiftEnter(textarea, 'keyup', 13, false, PRESS_TIME)
    dispatchShiftEnter(textarea, 'keydown', 13, false, PRESS_TIME)
  }
  await new Promise((resolve) => window.setTimeout(resolve, 300))
  dispatchShiftEnter(textarea, 'keyup', 13, false, PRESS_TIME + 80)
  await nextEventLoop()
}

it('commits Pinyin letters on Shift+Enter without adding a newline (#61767)', async () => {
  const { sent, textarea } = await openMacTerminal()

  await pressShiftEnterWhileComposing(textarea, 'cfs', false)

  expect(sent).toEqual(['cfs'])
})

it('still sends one newline after the Hangul syllable the IME passes Enter through', async () => {
  const { sent, textarea } = await openMacTerminal()

  await pressShiftEnterWhileComposing(textarea, '한', true)

  expect(sent).toEqual(['한', KITTY_SHIFT_ENTER])
})

it('keeps the deferred newline on Safari, which never redispatches the passed-through Enter', async () => {
  const { sent, textarea } = await openMacTerminal(SAFARI_MAC_UA)

  await pressShiftEnterWhileComposing(textarea, '한', false)

  expect(sent).toEqual(['한', KITTY_SHIFT_ENTER])
})
