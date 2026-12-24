// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { openStandaloneTerminal } from './open-standalone-terminal'

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ keybindings: {} })
  }
}))

describe('openStandaloneTerminal promptLabel localization', () => {
  let container: HTMLDivElement

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom lacks canvas 2D; xterm only calls measureText during open().
      { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D
    )
    await setRendererUiLanguage('en')
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    container.remove()
    await setRendererUiLanguage('en')
    if (Terminal.strings) {
      Terminal.strings.promptLabel = 'Terminal input'
    }
  })

  it('synchronizes textarea aria-label and promptLabel on language change and stops on dispose', async () => {
    const standalone = openStandaloneTerminal({
      container,
      options: { cols: 80, rows: 24, allowProposedApi: true },
      kittyKeyboardModes: new TerminalKittyKeyboardModeTracker({ kittyKeyboard: false }),
      sessionKey: 'plain-ssh:test',
      sendInput: () => true,
      answersQueries: false,
      getSettings: () => null,
      getMacOptionAsAlt: () => 'false',
      getTerminalInput: () => null,
      getKnownHostPlatform: () => null
    })

    if (!standalone) {
      throw new Error('Expected openStandaloneTerminal to return a terminal')
    }
    const textarea = standalone.terminal.textarea
    if (!textarea) {
      throw new Error('Expected xterm helper textarea to be mounted')
    }
    expect(Terminal.strings.promptLabel).toBe('Terminal input')
    expect(textarea.getAttribute('aria-label')).toBe('Terminal input')

    await setRendererUiLanguage('zh-Hant')
    expect(Terminal.strings.promptLabel).toBe('終端機輸入')
    expect(textarea.getAttribute('aria-label')).toBe('終端機輸入')

    standalone.dispose()
    standalone.dispose()

    await setRendererUiLanguage('en')
    expect(Terminal.strings.promptLabel).toBe('終端機輸入')
    expect(textarea.getAttribute('aria-label')).toBe('終端機輸入')
  })
})
