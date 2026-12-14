// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function writeTerminal(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

function openTerminal(
  cols = 80,
  rows = 24
): {
  terminal: Terminal
  textarea: HTMLTextAreaElement
  compositionView: HTMLElement
} {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal({ cols, rows })
  terminal.open(container)
  const textarea = terminal.textarea
  const compositionView = container.querySelector<HTMLElement>('.composition-view')
  if (!textarea || !compositionView) {
    throw new Error('xterm composition elements were not created')
  }
  return { terminal, textarea, compositionView }
}

function dispatchCompositionEvent(
  textarea: HTMLTextAreaElement,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data: string = ''
): void {
  const event = new CompositionEvent(type, { bubbles: true })
  Object.defineProperty(event, 'data', { value: data })
  textarea.dispatchEvent(event)
}

function startPreedit(textarea: HTMLTextAreaElement, text: string): void {
  dispatchCompositionEvent(textarea, 'compositionstart')
  dispatchCompositionEvent(textarea, 'compositionupdate', text)
  textarea.value = text
}

function readRemainder(compositionView: HTMLElement): string | null {
  return compositionView.querySelector('.xterm-composition-remainder')?.textContent ?? null
}

describe('xterm IME composition remainder overlay', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only calls measureText on this stub.
      { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('renders the mid-line row remainder in the alternate screen buffer for fullscreen TUIs', async () => {
    const { terminal, textarea, compositionView } = openTerminal(80, 10)
    // Claude Code fullscreen prompt (?1049h) with inverse painted caret on 저 and space-padded tail.
    const prefix = '❯ 안녕하세요. '
    const tail = '저는 사람입니다.'
    const trailingSpaces = ' '.repeat(80 - 30)
    await writeTerminal(
      terminal,
      `\x1b[?1049h\x1b[?25l\x1b[1;1H${prefix}\x1b[7m저\x1b[27m는 사람입니다.${trailingSpaces}\x1b[1;15H`
    )

    startPreedit(textarea, '가')

    expect(compositionView.querySelector('.xterm-composition-preedit')?.textContent).toBe(
      '\u200E가\u200E'
    )
    expect(readRemainder(compositionView)).toBe(tail)

    dispatchCompositionEvent(textarea, 'compositionend', '가')
    expect(readRemainder(compositionView)).toBeNull()
    terminal.dispose()
  })

  it('stops alternate-screen remainders before sidebars, borders, and trailing painted spaces', async () => {
    const { terminal, textarea, compositionView } = openTerminal(80, 10)

    // End-of-input before an unbordered sidebar that does not reach cols - 1, with multiple columns.
    await writeTerminal(
      terminal,
      `\x1b[?1049h\x1b[1;1H┃  ${' '.repeat(20)}curate     12.9K\x1b[1;4H`
    )
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBeNull()
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Mid-line before a vertical border sidebar: keep editable tail, exclude border + sidebar.
    await writeTerminal(terminal, '\x1b[2J\x1b[1;1H┃  안녕하세요     │ curate\x1b[1;8H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('하세요')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Short (<4) space gutter crossing background colors between input box and sidebar.
    await writeTerminal(
      terminal,
      '\x1b[2J\x1b[1;1H\x1b[48;2;30;30;30m안녕하세 \x1b[48;2;10;10;10m \x1b[48;2;30;30;30mcurate\x1b[0m\x1b[1;5H'
    )
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('하세')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Trailing painted spaces (<4) at end-of-input do not create a whitespace-only remainder.
    await writeTerminal(terminal, '\x1b[2J\x1b[1;1H\x1b[48;2;30;30;30m안녕  \x1b[0m\x1b[1;5H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBeNull()
    terminal.dispose()
  })

  it('preserves mid-line text after a lone fake-caret background but excludes a same-bg gutter into a sidebar', async () => {
    const { terminal, textarea, compositionView } = openTerminal(80, 10)
    await writeTerminal(
      terminal,
      '\x1b[?1049h\x1b[1;1H❯ 안녕\x1b[48;2;255;255;255m \x1b[49m 하세요\x1b[1;7H'
    )

    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('  하세요')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Cursor on a trailing space that shares the preceding text's background must still stop at the sidebar bg change.
    await writeTerminal(
      terminal,
      '\x1b[2J\x1b[1;1H\x1b[48;2;30;30;30mabc \x1b[48;2;10;10;10m SIDE\x1b[0m\x1b[1;4H'
    )
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBeNull()
    terminal.dispose()
  })

  it('clamps alternate-buffer overlay width at detected fixed boundaries without clipping normal buffers', async () => {
    // CharSizeService measures 32 'W' glyphs via offsetWidth / 32 -> 10px cell width.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.classList.contains('xterm-char-measure-element') ? 320 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.classList.contains('xterm-char-measure-element') ? 20 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.classList.contains('xterm-composition-preedit')) {
        return new DOMRect(0, 0, 20, 20)
      }
      return new DOMRect(0, 0, 0, 0)
    })
    const { terminal, textarea, compositionView } = openTerminal(20, 10)

    // Alt buffer `abcd│SIDE` at col 0 with 2-cell (20px) preedit: clips at col 4 (40px) before `│`.
    await writeTerminal(terminal, '\x1b[?1049h\x1b[1;1Habcd│SIDE\x1b[1;1H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('abcd')
    expect(compositionView.style.maxWidth).toBe('40px')
    expect(
      compositionView.querySelector<HTMLElement>('.xterm-composition-remainder')?.style.display
    ).toBe('')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Alt buffer `a│SIDE` at col 0: 1-cell (10px) field cannot fit 20px preedit + remainder; hide remainder without slicing preedit.
    await writeTerminal(terminal, '\x1b[2J\x1b[1;1Ha│SIDE\x1b[1;1H')
    startPreedit(textarea, '가')
    expect(
      compositionView.querySelector<HTMLElement>('.xterm-composition-remainder')?.style.display
    ).toBe('none')
    expect(compositionView.style.maxWidth).toBe('200px')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Normal buffer keeps terminal-edge maxWidth (20 cols * 10px = 200px).
    await writeTerminal(terminal, '\x1b[?1049l\x1b[2J\x1b[1;1Habcd│SIDE\x1b[1;1H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('abcd')
    expect(compositionView.style.maxWidth).toBe('200px')
    terminal.dispose()
  })

  it('preserves normal-buffer mid-line remainders and RPROMPT boundaries', async () => {
    const { terminal, textarea, compositionView } = openTerminal(40, 10)
    // Normal buffer without RPROMPT preserves wide internal spaces.
    await writeTerminal(terminal, '\x1b[1;1Hecho    foo\x1b[1;1H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('echo    foo')
    dispatchCompositionEvent(textarea, 'compositionend', '')

    // Normal buffer with right-aligned RPROMPT trims before the gap.
    const left = 'echo hi'
    const rprompt = '[main]'
    const gap = ' '.repeat(40 - left.length - rprompt.length)
    await writeTerminal(terminal, `\x1b[2J\x1b[1;1H${left}${gap}${rprompt}\x1b[1;6H`)
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('hi')
    terminal.dispose()
  })

  it('recomputes remainder boundaries when switching between normal and alternate buffers', async () => {
    const { terminal, textarea, compositionView } = openTerminal(60, 10)
    // Same row text in normal buffer keeps wide internal spaces (no right-aligned suffix).
    await writeTerminal(terminal, '\x1b[1;1Hhi      side\x1b[1;1H')
    startPreedit(textarea, '가')
    expect(readRemainder(compositionView)).toBe('hi      side')

    // Entering alternate buffer with identical row bytes invalidates the key and drops the sidebar.
    await writeTerminal(terminal, '\x1b[?1049h\x1b[1;1Hhi      side\x1b[1;1H')
    dispatchCompositionEvent(textarea, 'compositionupdate', '간')
    expect(readRemainder(compositionView)).toBe('hi')
    terminal.dispose()
  })

  it('skips remainder rebuilds when sidebar cells past an alternate-buffer boundary tick, but rebuilds on border or editable edits', async () => {
    const { terminal, textarea, compositionView } = openTerminal(60, 10)
    await writeTerminal(terminal, '\x1b[?1049h\x1b[1;1Habcd│ ⠋\x1b[1;1H')
    startPreedit(textarea, '가')

    const remainder = compositionView.querySelector<HTMLElement>('.xterm-composition-remainder')
    expect(remainder?.textContent).toBe('abcd')
    if (!remainder) {
      throw new Error('expected composition remainder element')
    }

    // Sentinel style detects whether _renderCompositionRemainder runs on subsequent updates.
    remainder.style.fontWeight = '300'

    // Mutating and extending sidebar cells strictly right of `│` must hit the bounded cache key.
    await writeTerminal(terminal, '\x1b[1;6H ⠙ 12.9K (1%)\x1b[1;1H')
    dispatchCompositionEvent(textarea, 'compositionupdate', '간')
    expect(remainder.style.fontWeight).toBe('300')
    expect(remainder.textContent).toBe('abcd')

    // Mutating an editable cell left of `│` invalidates the bounded key and rebuilds.
    await writeTerminal(terminal, '\x1b[1;3HX\x1b[1;1H')
    dispatchCompositionEvent(textarea, 'compositionupdate', '강')
    expect(remainder.style.fontWeight).toBe('normal')
    expect(remainder.textContent).toBe('abXd')

    // Removing the border `│` itself invalidates and extends the remainder past the old boundary.
    remainder.style.fontWeight = '300'
    await writeTerminal(terminal, '\x1b[1;5H_\x1b[1;1H')
    dispatchCompositionEvent(textarea, 'compositionupdate', '가')
    expect(remainder.style.fontWeight).toBe('normal')
    expect(remainder.textContent).toBe('abXd_ ⠙ 12.9K (1%)')
    terminal.dispose()
  })
})
