// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installCompletedFramePresent } from './terminal-completed-frame-present'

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

it('shows a finished synchronized frame when the next one opens before the animation frame', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal({ cols: 40, rows: 4 })
  terminal.open(container)
  installCompletedFramePresent(terminal)
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  await write('')
  await new Promise(requestAnimationFrame)
  // No animation frame falls between the frames, as when a TUI repaints continuously.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  // Opening the terminal just painted; move past the present rate limit.
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_000)

  await write('\x1b[?2026h\x1b[Hframe one\x1b[?2026l')
  await write('\x1b[?2026h\x1b[Hframe two')

  const shown = container.querySelector('.xterm-rows')?.textContent
  expect(shown).toContain('frame one')
  expect(shown).not.toContain('frame two')
  terminal.dispose()
})
