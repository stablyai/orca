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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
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

  it('preserves mid-line text after a fake-caret background on a space in the alternate buffer', async () => {
    const { terminal, textarea, compositionView } = openTerminal(80, 10)
    await writeTerminal(
      terminal,
      '\x1b[?1049h\x1b[1;1H❯ 안녕\x1b[48;2;255;255;255m \x1b[49m 하세요\x1b[1;7H'
    )

    startPreedit(textarea, '가')

    expect(readRemainder(compositionView)).toBe('  하세요')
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
})
