import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { errorMessage } from '#shared/errors/error-message'
import {
  attachInlineImages,
  captureTerminalInlineImageCell,
  detachInlineImages
} from './pane-inline-images'
import { primeTerminalImageAddon } from './terminal-image-addon-loader'
import { waitForFixtureWrite } from './inline-image-fixture-waits'

function pixel(canvas: HTMLCanvasElement | null | undefined, x = 0, y = 0): number[] | null {
  const data = canvas?.getContext('2d')?.getImageData(x, y, 1, 1).data
  return data ? Array.from(data) : null
}

export const unicodeCells = defineFixture({
  render: () => (
    <>
      <div data-kitty-terminal />
      <pre data-testid="kitty-placeholder-result" />
    </>
  ),
  interact: async (frame) => {
    const container = frame.querySelector<HTMLElement>('[data-kitty-terminal]')
    const result = frame.querySelector<HTMLElement>('[data-testid="kitty-placeholder-result"]')
    if (!container || !result) {
      throw new Error('Kitty placeholder fixture did not mount')
    }
    await primeTerminalImageAddon()
    const terminal = new Terminal({ allowProposedApi: true, cols: 8, rows: 4, scrollback: 3 })
    const pane: Parameters<typeof attachInlineImages>[0] = { terminal, id: 1, imageAddon: null }
    terminal.open(container)
    try {
      attachInlineImages(pane)
      const addon = pane.imageAddon
      if (!addon) {
        throw new Error('Inline image addon did not load')
      }
      const write = (data: string): Promise<void> =>
        new Promise((resolve) => terminal.write(data, resolve))
      const red = [228, 34, 59, 255]
      const blue = [24, 55, 199, 255]
      const place = async (
        id: number,
        rgba: number[],
        virtual = true,
        width = 16,
        height = 8,
        cols = 2
      ): Promise<void> => {
        const image = btoa(String.fromCharCode(...rgba).repeat(width * height))
        const unicode = virtual ? 'U=1,' : ''
        await waitForFixtureWrite(
          () =>
            write(
              `\x1b_Ga=T,f=32,s=${width},v=${height},c=${cols},r=1,C=1,q=2,${unicode}i=${id};${image}\x1b\\`
            ),
          (resolve) => addon.onImageAdded(resolve),
          `Timed out storing Kitty image ${id} (${virtual ? 'virtual' : 'physical'})`
        )
      }
      const readCell = (x: number, y: number): number[] | null => {
        const capture = captureTerminalInlineImageCell(terminal, x, y)
        const color = pixel(capture?.readCanvas())
        capture?.release()
        return color
      }

      const glyph = '\u{10eeee}'
      // Under storage pressure, both separate visible runs must be counted before eviction.
      const storageCleared = addon.storageUsage === 0
      await place(81, red, true, 210, 210, 1)
      await place(82, blue, true, 210, 210, 1)
      await place(83, red, true, 210, 210, 1)
      await write(
        `\x1b[2;1H\x1b[38;5;81m${glyph}\u0305\u0305\x1b[0m \x1b[38;5;82m${glyph}\u0305\u0305\x1b[0m`
      )
      await waitForFixtureWrite(
        () => write(`\x1b[3;1H\x1b[38;5;83m${glyph}\u0305\u0305\x1b[0m`),
        (resolve) => terminal.onWriteParsed(resolve),
        'Timed out parsing the separate visible Kitty runs'
      )
      const visibleBeforePressure = [readCell(0, 1), readCell(2, 1), readCell(0, 2)]
      await write('\x1b[3;1H\x1b[2K')
      const usageBeforePressure = addon.storageUsage
      addon.storageLimit = 0.5
      const visibleAfterPressure = [readCell(0, 1), readCell(2, 1)]
      const pressureEvictedImage =
        usageBeforePressure > 0.5 && addon.storageUsage < usageBeforePressure
      await write(`\x1b[3;1H\x1b[38;5;83m${glyph}\u0305\u0305\x1b[0m`)
      const erasedPlacement = readCell(0, 2)

      addon.storageLimit = 128
      await write('\x1b[2J')
      await place(71, red)
      // The second tile inherits the first tile's row. The third is outside the two-column placement.
      await write(`\x1b[2;1H\x1b[38;5;71m${glyph}\u0305\u0305${glyph}${glyph}\x1b[0m`)
      terminal.refresh(0, 3)
      const painted = await new Promise<(number[] | null)[]>((resolve, reject) => {
        let raf = 0
        const cleanup = (): void => {
          clearTimeout(deadline)
          cancelAnimationFrame(raf)
        }
        const fail = (error: unknown): void => {
          cleanup()
          reject(error)
        }
        const deadline = setTimeout(() => {
          fail(new Error('Timed out painting virtual Kitty image 71 at row 1'))
        }, 5000)
        const check = (): void => {
          try {
            const layer = container.querySelector<HTMLCanvasElement>(
              'canvas[class*="xterm-image-layer"]'
            )
            if (layer?.width && layer.height) {
              const row = Math.floor((1.5 * layer.height) / terminal.rows)
              const colors = [0, 1, 2].map((col) =>
                pixel(layer, Math.floor(((col + 0.5) * layer.width) / terminal.cols), row)
              )
              if (colors[0]?.[0] === red[0] && colors[1]?.[0] === red[0]) {
                cleanup()
                resolve(colors)
                return
              }
            }
            raf = requestAnimationFrame(check)
          } catch (error) {
            const detail = errorMessage(error)
            fail(
              new Error(`Failed sampling virtual Kitty image 71 at row 1: ${detail}`, {
                cause: error
              })
            )
          }
        }
        check()
      })
      const initial = [readCell(0, 1), readCell(1, 1), readCell(2, 1)]
      const originalTile = captureTerminalInlineImageCell(terminal, 1, 1)
      await write(`\x1b[2;2H\x1b[38;5;71m${glyph}\u0305\u0305\x1b[0m`)
      const differentTile = originalTile?.hasCanvas() ?? false
      originalTile?.release()
      const old = captureTerminalInlineImageCell(terminal, 1, 1)
      await place(71, red)
      const stale = pixel(old?.readCanvas())
      old?.release()
      const fresh = readCell(1, 1)

      await place(73, red, true, 2, 64, 3)
      await write(`\x1b[3;1H\x1b[38;5;73m${glyph}\u0305\u0305${glyph}${glyph}\x1b[0m`)
      const letterbox = [readCell(0, 2), readCell(1, 2), readCell(2, 2)]

      await write('\x1b[4;1H')
      await place(72, blue, false)
      const physical = readCell(0, 3)
      result.textContent = JSON.stringify({
        painted,
        initial,
        differentTile,
        stale,
        fresh,
        letterbox,
        physical,
        storageCleared,
        visibleBeforePressure,
        visibleAfterPressure,
        pressureEvictedImage,
        erasedPlacement
      })
    } finally {
      detachInlineImages(pane)
      terminal.dispose()
    }
  }
})
