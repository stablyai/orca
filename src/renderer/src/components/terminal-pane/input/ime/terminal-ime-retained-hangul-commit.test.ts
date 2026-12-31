// @vitest-environment happy-dom
/** macOS 2-Set right after an input-source switch: plain-commits ㅇ, then rebuilds it as 아 by replacing it (#9738, m4air trace). */
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTerminalImeNativeTextForwarder } from './terminal-ime-native-text-forwarder'
import { installTerminalImeRetainedHangulCommit } from './terminal-ime-retained-hangul-commit'

function open() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal()
  terminal.open(container)
  const textarea = terminal.textarea!
  const forwarder = installTerminalImeNativeTextForwarder({
    terminalElement: terminal.element,
    isComposing: () => false,
    sendInput: (data) => terminal.input(data),
    getKittyKeyboardFlags: () => 0,
    subscribeToTerminalData: (listener) => terminal.onData(listener)
  })
  terminal.attachCustomKeyEventHandler((event) => !forwarder.claimKeyEvent(event))
  const emitted: string[] = []
  terminal.onData((d) => emitted.push(d))
  return { emitted, terminal, textarea, forwarder, container }
}

function keydown(textarea: HTMLTextAreaElement, key: string, code: string, keyCode: number) {
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key, code, keyCode, bubbles: true }))
}

function plainCommit(textarea: HTMLTextAreaElement, data: string) {
  textarea.setRangeText(data, textarea.selectionStart, textarea.selectionEnd, 'end')
  textarea.dispatchEvent(new InputEvent('input', { data, inputType: 'insertText', bubbles: true }))
}

function composition(
  textarea: HTMLTextAreaElement,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data?: string
) {
  const event = new CompositionEvent(type, { bubbles: true })
  if (data !== undefined) {
    Object.defineProperty(event, 'data', { value: data })
  }
  textarea.dispatchEvent(event)
}

// Blink writes the composing range, then fires input(insertCompositionText).
function compositionText(textarea: HTMLTextAreaElement, start: number, text: string) {
  composition(textarea, 'compositionupdate', text)
  textarea.value = textarea.value.slice(0, start) + text
  textarea.setSelectionRange(start + text.length, start + text.length)
  textarea.dispatchEvent(
    new InputEvent('input', { data: text, inputType: 'insertCompositionText', bubbles: true })
  )
}

function nextEventLoop(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0))
}

describe('#9738 plain-committed jamo rebuilt in place', () => {
  let pane: ReturnType<typeof open>

  beforeEach(() => {
    // happy-dom has no 2D canvas, and xterm measures text on open().
    vi.stubGlobal('OffscreenCanvas', undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm only calls measureText on this stub.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
    pane = open()
  })

  afterEach(() => {
    pane.forwarder.dispose()
    pane.terminal.dispose()
    pane.container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function composeSyllable() {
    keydown(pane.textarea, 'ㅈ', 'KeyW', 229)
    composition(pane.textarea, 'compositionstart')
    compositionText(pane.textarea, 0, '전')
  }

  // Chromium fires the next keydown while the previous syllable still composes, so the forwarder never claims it.
  async function xtermDeliversJamoTypedDuringComposition() {
    composeSyllable()
    keydown(pane.textarea, 'ㅎ', 'KeyG', 229)
    composition(pane.textarea, 'compositionend', '전')
    plainCommit(pane.textarea, 'ㅎ')
    await nextEventLoop()
  }

  // The keydown is claimed, but its commit lands before xterm's finalizer has sent the syllable.
  async function xtermDeliversClaimedJamo() {
    composeSyllable()
    composition(pane.textarea, 'compositionend', '전')
    keydown(pane.textarea, 'ㅎ', 'KeyG', 71)
    plainCommit(pane.textarea, 'ㅎ')
    await nextEventLoop()
  }

  it.each([
    ['동', 'ㅎ', 'KeyG', 71, 'ㅐ', 'KeyO'],
    ['천', 'ㅊ', 'KeyC', 67, 'ㅓ', 'KeyJ'],
    ['동', 'ㅇ', 'KeyD', 68, 'ㅣ', 'KeyL']
  ] as const)(
    'keeps the plain jamo in %s%s when the vowel beats the finalizer',
    async (syllable, initial, code, keyCode, vowel, vowelCode) => {
      const { textarea, emitted } = pane
      composition(textarea, 'compositionstart')
      compositionText(textarea, 0, syllable)
      composition(textarea, 'compositionend', syllable)
      keydown(textarea, initial, code, keyCode)
      plainCommit(textarea, initial)
      // The IME owns this key. Both insertText events precede the pending finalizer.
      keydown(textarea, 'Process', vowelCode, 229)
      plainCommit(textarea, vowel)
      await nextEventLoop()

      expect(emitted.join('')).toBe(syllable + initial + vowel)
    }
  )

  it('replaces the jamo once when 2-Set rebuilds it immediately', async () => {
    const { textarea, emitted } = pane
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, '동')
    composition(textarea, 'compositionend', '동')
    keydown(textarea, 'ㅎ', 'KeyG', 71)
    plainCommit(textarea, 'ㅎ')
    keydown(textarea, 'ㅐ', 'KeyO', 229)
    textarea.setSelectionRange(1, 2)
    composition(textarea, 'compositionstart')
    compositionText(textarea, 1, '해')
    composition(textarea, 'compositionend', '해')
    await nextEventLoop()

    expect(emitted.join('')).toBe('동ㅎ\x7f해')
  })

  it.each([
    ['before', false],
    ['after', true]
  ])('replaces a repeated jamo once when rebuilt %s the finalizer', async (_order, settleFirst) => {
    const { textarea, emitted } = pane
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, 'ㅋ')
    composition(textarea, 'compositionend', 'ㅋ')
    keydown(textarea, 'ㅋ', 'KeyZ', 90)
    plainCommit(textarea, 'ㅋ')
    if (settleFirst) {
      await nextEventLoop()
    }
    keydown(textarea, 'ㅏ', 'KeyK', 229)
    textarea.setSelectionRange(1, 2)
    composition(textarea, 'compositionstart')
    compositionText(textarea, 1, '카')
    composition(textarea, 'compositionend', '카')
    await nextEventLoop()

    expect(emitted.join('')).toBe('ㅋㅋ\x7f카')
  })

  it('replaces a repeated jamo once when the first composition ended without data', async () => {
    const { textarea, emitted } = pane
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, 'ㅋ')
    composition(textarea, 'compositionend', '')
    keydown(textarea, 'ㅋ', 'KeyZ', 90)
    plainCommit(textarea, 'ㅋ')
    keydown(textarea, 'ㅏ', 'KeyK', 229)
    textarea.setSelectionRange(1, 2)
    composition(textarea, 'compositionstart')
    compositionText(textarea, 1, '카')
    composition(textarea, 'compositionend', '카')
    await nextEventLoop()

    expect(emitted.join('')).toBe('ㅋㅋ\x7f카')
  })

  it('replaces a jamo once when a cancelled preedit came before it', async () => {
    const { textarea, emitted } = pane
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, 'ㅎ')
    keydown(textarea, 'Backspace', 'Backspace', 229)
    compositionText(textarea, 0, '')
    composition(textarea, 'compositionend', '')
    keydown(textarea, 'ㅋ', 'KeyZ', 90)
    plainCommit(textarea, 'ㅋ')
    await nextEventLoop()
    keydown(textarea, 'ㅏ', 'KeyK', 229)
    textarea.setSelectionRange(0, 1)
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, '카')
    composition(textarea, 'compositionend', '카')
    await nextEventLoop()

    expect(emitted.join('')).toBe('ㅋ\x7f카')
  })

  async function rebuildJamo() {
    keydown(pane.textarea, 'ㅏ', 'KeyK', 229)
    pane.textarea.setSelectionRange(1, 2)
    composition(pane.textarea, 'compositionstart')
    compositionText(pane.textarea, 1, '하')
    composition(pane.textarea, 'compositionend', '하')
    await nextEventLoop()
  }

  it.each([
    ['typed during a composition', xtermDeliversJamoTypedDuringComposition],
    ['claimed before the finalizer ran', xtermDeliversClaimedJamo]
  ])('erases a jamo xterm delivered: %s', async (_order, deliverJamo) => {
    await deliverJamo()
    await rebuildJamo()

    expect(pane.emitted.join('')).toBe('전ㅎ\x7f하')
  })

  it.each([
    ['a click report', () => pane.terminal.input('\x1b[<0;5;5M')],
    ['a wheel cursor move', () => pane.terminal.input('\x1b[A')],
    ['a paste that keeps the field', () => pane.terminal.input('\x1b[200~x\x1b[201~')]
  ])('erases nothing after %s moved the cursor off the jamo', async (_cause, moveCursor) => {
    await xtermDeliversJamoTypedDuringComposition()
    moveCursor()
    await rebuildJamo()

    expect(pane.emitted.join('')).not.toContain('\x7f')
  })
})

describe('retaining a jamo xterm sends', () => {
  it('erases it only after the terminal data shows it was sent', () => {
    const element = document.createElement('div')
    const textarea = document.createElement('textarea')
    element.appendChild(textarea)
    document.body.appendChild(element)
    const sent: string[] = []
    let terminalData: (data: string) => void = () => undefined
    const retained = installTerminalImeRetainedHangulCommit({
      terminalElement: element,
      sendInput: (data) => sent.push(data),
      getKittyKeyboardFlags: () => 0,
      subscribeToTerminalData: (listener) => {
        terminalData = listener
        return { dispose: () => undefined }
      }
    })
    const commitJamoAfterSyllable = () => {
      textarea.value = '전'
      textarea.setSelectionRange(1, 1)
      plainCommit(textarea, 'ㅎ')
    }
    const beginRebuild = () => {
      textarea.setSelectionRange(1, 2)
      textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    }

    commitJamoAfterSyllable()
    // The pending syllable leaves without the jamo, so a rebuild now must not erase anything.
    terminalData('전')
    beginRebuild()
    expect(sent).toEqual([])

    commitJamoAfterSyllable()
    // Backspace flushes the pending text and erases the jamo from the PTY itself.
    keydown(textarea, 'Backspace', 'Backspace', 8)
    terminalData('전ㅎ')
    beginRebuild()
    expect(sent).toEqual([])

    commitJamoAfterSyllable()
    // The jamo is never sent and a mouse paste empties the field; ㅎㅎ is then typed as ordinary compositions.
    textarea.value = ''
    composition(textarea, 'compositionstart')
    compositionText(textarea, 0, 'ㅎ')
    composition(textarea, 'compositionend', 'ㅎ')
    composition(textarea, 'compositionstart')
    compositionText(textarea, 1, 'ㅎ')
    // The first ㅎ leaves while the second composes at the unsent jamo's offset.
    terminalData('ㅎ')
    textarea.setSelectionRange(1, 2)
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertCompositionText', bubbles: true })
    )
    expect(sent).toEqual([])

    commitJamoAfterSyllable()
    terminalData('전ㅎ')
    beginRebuild()
    expect(sent).toEqual(['\x7f'])

    retained.dispose()
    element.remove()
  })
})
