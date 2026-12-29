// @vitest-environment happy-dom

import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const context: CanvasRenderingContext2D = Object.create(null)
    context.measureText = () =>
      Object.assign(Object.create(null), {
        width: 10,
        fontBoundingBoxAscent: 15,
        fontBoundingBoxDescent: 5
      })
    return context
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('underlines every row of a link a full-screen program wrapped itself', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal({ cols: 20, rows: 6 })
  terminal.open(container)
  const row = (text: string, uri: string): string =>
    `| \x1b]8;;${uri}\x1b\\${text}\x1b]8;;\x1b\\ |\r\n`
  const uri = 'https://example.com/one/two/three'
  terminal.write(
    `\x1b[?1049h\x1b[H${row('other', 'https://example.com')}${row('https://exam', uri)}${row('ple.com/one/', uri)}${row('two/three', uri)}text`
  )
  await vi.advanceTimersByTimeAsync(1_000)

  const underlined = (): string[] =>
    [...container.querySelectorAll('.xterm-rows > div')].map((element) =>
      [...element.querySelectorAll<HTMLElement>('span')]
        .filter((span) => span.style.textDecoration === 'underline')
        .map((span) => span.textContent)
        .join('')
    )
  const screen = container.querySelector<HTMLElement>('.xterm-screen')
  // happy-dom reports no padding for an unstyled element, and xterm needs a number.
  screen?.style.setProperty('padding', '0px')
  screen?.dispatchEvent(new MouseEvent('mousemove', { clientX: 45, clientY: 50, bubbles: true }))
  expect(underlined()).toEqual(['', 'https://exam', 'ple.com/one/', 'two/three', '', ''])

  screen?.dispatchEvent(new MouseEvent('mouseleave'))
  expect(underlined()).toEqual(['', '', '', '', '', ''])
  terminal.dispose()
})
