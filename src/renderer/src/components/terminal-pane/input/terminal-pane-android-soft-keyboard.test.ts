// @vitest-environment happy-dom
import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installTerminalImeCompositionRoute } from './ime/terminal-ime-composition-route'
import {
  dispatchImeInput,
  dispatchKey,
  nextEventLoop,
  openKittyPane
} from './terminal-pane-input-test-harness'

const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 16; SM-S938B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'

beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID_CHROME_UA)
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

// Samsung Keyboard wraps each commit or deletion in a bare 229 keydown/keyup pair (#50460).
async function sendSoftKeyboardEdit(
  textarea: HTMLTextAreaElement,
  inputType: 'insertText' | 'deleteContentBackward',
  data: string | null,
  nextValue: string
): Promise<void> {
  dispatchKey(textarea, 'keydown', 'Unidentified', '', 229)
  dispatchImeInput(textarea, 'beforeinput', inputType, data)
  textarea.value = nextValue
  dispatchImeInput(textarea, 'input', inputType, data)
  dispatchKey(textarea, 'keyup', 'Unidentified', '', 229)
  await nextEventLoop()
}

it('sends Android soft-keyboard letters and Backspace to the PTY', async () => {
  const { sent, textarea } = await openKittyPane('')

  await sendSoftKeyboardEdit(textarea, 'insertText', 'h', 'h')
  await sendSoftKeyboardEdit(textarea, 'insertText', 'i', 'hi')
  await sendSoftKeyboardEdit(textarea, 'deleteContentBackward', null, 'h')

  expect(sent).toEqual(['h', 'i', '\x7f'])
})

// The shell echoes what it was sent; a DEL rubs out one cell.
function echoLikeAShell(terminal: Terminal): void {
  terminal.onData((data) => terminal.write(data.replace(/\x7f/g, '\b \b')))
}

async function typeWordThenTapSuggestion(
  textarea: HTMLTextAreaElement,
  typed: string,
  suggestion: string
): Promise<void> {
  for (const [index, letter] of [...typed].entries()) {
    await sendSoftKeyboardEdit(textarea, 'insertText', letter, typed.slice(0, index + 1))
  }
  // From prith-pal's device trace (#50509): the caret stays at the end while the composition
  // rewrites the word that was already sent.
  textarea.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
  dispatchKey(textarea, 'keydown', 'Unidentified', '', 229)
  dispatchImeInput(textarea, 'beforeinput', 'insertCompositionText', suggestion)
  textarea.value = suggestion
  dispatchImeInput(textarea, 'input', 'insertCompositionText', suggestion)
  dispatchKey(textarea, 'keyup', 'Unidentified', '', 229)
  textarea.dispatchEvent(
    new CompositionEvent('compositionend', { data: suggestion, bubbles: true })
  )
  // Samsung's auto-space follows at once, before xterm's finalizer runs.
  await sendSoftKeyboardEdit(textarea, 'insertText', ' ', `${suggestion} `)
  await nextEventLoop()
}

async function openRoutedPane(): Promise<Awaited<ReturnType<typeof openKittyPane>>> {
  const pane = await openKittyPane('')
  const transport = { getPtyId: () => 'pty-1' }
  installTerminalImeCompositionRoute({
    terminalElement: pane.terminal.element,
    terminal: pane.terminal,
    capturedTransport: transport,
    getCurrentTransport: () => transport
  })
  return pane
}

it('replaces a word Samsung Keyboard recomposes before the caret', async () => {
  const { sent, textarea, terminal } = await openRoutedPane()
  echoLikeAShell(terminal)

  await typeWordThenTapSuggestion(textarea, 'wrold', 'world')

  expect(sent.join('')).toBe('wrold\x7f\x7f\x7f\x7forld ')
})

it('never sends DELs when the screen no longer shows the recomposed word', async () => {
  const { sent, textarea } = await openRoutedPane()

  // No echo stands in for history recall or a paste: the shell line isn't the textarea's word.
  await typeWordThenTapSuggestion(textarea, 'wrold', 'world')

  expect(sent.join('')).not.toContain('\x7f')
})
