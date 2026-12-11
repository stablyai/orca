// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Exercises the patched xterm CompositionHelper: the row tail it redraws after a mid-line preedit.

const DIVIDER_COLUMN = 30

let terminal: Terminal | undefined

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only measures text.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 10 })
  } as unknown as CanvasRenderingContext2D)
})

afterEach(() => {
  terminal?.dispose()
  terminal = undefined
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function openTerminal(row: string, cursorColumn: number): Promise<Terminal> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const term = new Terminal({ cols: 60, rows: 4 })
  terminal = term
  term.open(container)
  await new Promise<void>((resolve) =>
    term.write(`\x1b[?1049h\x1b[H${row}\x1b[1;${cursorColumn + 1}H`, resolve)
  )
  return term
}

function dispatchComposition(
  term: Terminal,
  type: 'compositionstart' | 'compositionupdate',
  data = ''
): void {
  const event = new CompositionEvent(type, { bubbles: true })
  // happy-dom ignores CompositionEventInit.data, but Chromium supplies it.
  Object.defineProperty(event, 'data', { value: data })
  if (!term.textarea) {
    throw new Error('xterm helper textarea was not created')
  }
  term.textarea.dispatchEvent(event)
}

function compose(term: Terminal, data: string): void {
  dispatchComposition(term, 'compositionstart')
  dispatchComposition(term, 'compositionupdate', data)
}

function renderedTail(term: Terminal): string | null {
  return (
    term.element?.querySelector('.composition-view .xterm-composition-remainder')?.textContent ??
    null
  )
}

/** A main composer and a side pane sharing one row, as in a split-pane TUI. */
function splitRow(mainDraft: string, sideDraft: string, divider = '│'): string {
  return `${mainDraft.padEnd(DIVIDER_COLUMN)}${divider} ${sideDraft}`
}

describe('xterm IME composition tail', () => {
  it.each(['│', '┊'])(
    'leaves a side pane past a %s divider on its own columns',
    async (divider) => {
      const mainDraft = '› hi'
      const term = await openTerminal(splitRow(mainDraft, 'side draft', divider), mainDraft.length)

      compose(term, 'nihao')

      expect(renderedTail(term)).toBeNull()
    }
  )

  it('pushes only the field text before the padding mid-line', async () => {
    const term = await openTerminal(splitRow('› hello world', 'side draft'), '› hello '.length)

    compose(term, 'ni')

    expect(renderedTail(term)).toBe('world')
  })

  it('pushes the whole tail when the row has no gap wide enough for the preedit', async () => {
    const term = await openTerminal('$ echo foo bar  baz', '$ echo '.length)

    compose(term, 'nihao')

    expect(renderedTail(term)).toBe('foo bar  baz')
  })

  it('keeps ordinary same-fill spaces in the insertion preview as the preedit grows', async () => {
    const term = await openTerminal('$ echo foo   bar', '$ echo '.length)

    compose(term, 'n')
    expect(renderedTail(term)).toBe('foo   bar')

    dispatchComposition(term, 'compositionupdate', 'nihao')
    expect(renderedTail(term)).toBe('foo   bar')
  })

  it('keeps ordinary styled text in the preview when its fill key changes', async () => {
    const term = await openTerminal('$ echo foo      \x1b[40mbar', '$ echo '.length)
    term.options.theme = { background: '#000000', black: '#000000' }

    compose(term, 'n')

    expect(renderedTail(term)).toBe('foo      bar')
  })

  it('keeps the full tail when the preedit exactly fills the padding before a divider', async () => {
    const term = await openTerminal('$ echo foo   │ side draft', '$ echo '.length)

    compose(term, 'ni')
    expect(renderedTail(term)).toBe('foo')

    dispatchComposition(term, 'compositionupdate', 'hao')
    expect(renderedTail(term)).toBe('foo   │ side draft')
  })

  it('ends the tail at padding that paints the same colour through another encoding', async () => {
    // The field is blue as a 16-colour background; its padding is inverse 256-colour blue.
    const term = await openTerminal(
      '$ \x1b[44mfoo\x1b[0m\x1b[7;38;5;4m      \x1b[0m│ bar',
      '$ '.length
    )

    compose(term, 'ni')

    expect(renderedTail(term)).toBe('foo')
  })

  it('does not end the tail at a gap in another background', async () => {
    // The padding is painted blue, so it is not this field's padding.
    const term = await openTerminal('$ echo foo\x1b[44m      \x1b[49m│ bar', '$ echo '.length)

    compose(term, 'ni')

    expect(renderedTail(term)).toBe('foo      │ bar')
  })
})
