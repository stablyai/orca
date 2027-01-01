import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { defineFixture } from '@/component-fixtures/component-fixture'
import {
  attachInlineImages,
  captureTerminalInlineImageCell,
  detachInlineImages
} from './pane-inline-images'
import { primeTerminalImageAddon } from './terminal-image-addon-loader'
import { waitForFixtureWrite } from './inline-image-fixture-waits'

function pixel(canvas: HTMLCanvasElement | null | undefined): number[] | null {
  const data = canvas?.getContext('2d')?.getImageData(0, 0, 1, 1).data
  return data ? Array.from(data) : null
}

export const retainedRaster = defineFixture({
  render: () => (
    <>
      <div data-inline-image-terminal />
      <pre data-testid="inline-image-result" />
    </>
  ),
  interact: async (frame) => {
    const container = frame.querySelector<HTMLElement>('[data-inline-image-terminal]')
    const result = frame.querySelector<HTMLElement>('[data-testid="inline-image-result"]')
    if (!container || !result) {
      throw new Error('Inline image fixture did not mount')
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
      const place = async (row: number, id: number, rgba: number[]): Promise<void> => {
        const image = btoa(String.fromCharCode(...rgba))
        await waitForFixtureWrite(
          () =>
            write(
              `\x1b[${row + 1};1H\x1b_Ga=T,f=32,s=1,v=1,c=1,r=1,C=1,q=2,i=${id};${image}\x1b\\`
            ),
          (resolve) => addon.onImageAdded(resolve),
          `Timed out storing inline image ${id} at row ${row}`
        )
      }

      await place(2, 71, red)
      const original = captureTerminalInlineImageCell(terminal, 0, 2)
      const before = pixel(original?.readCanvas())
      await waitForFixtureWrite(
        () => write('\x1b[4;1H\r\noutside\r\ntext\r\nmore\r\n'),
        (resolve) => terminal.onWriteParsed(resolve),
        'Timed out parsing terminal scrollback output'
      )
      const afterTrim = pixel(original?.readCanvas())
      await place(3, 72, blue)
      const afterUnrelatedImage = pixel(original?.readCanvas())
      const doc = frame.ownerDocument
      const createElement = doc.createElement
      let presentWithoutCanvas: boolean | null = null
      let copyBlocked = false
      try {
        doc.createElement = new Proxy(createElement, {
          apply(target, receiver, args) {
            if (args[0] === 'canvas') {
              throw new Error('Presence checks must not allocate an image canvas')
            }
            return Reflect.apply(target, receiver, args)
          }
        })
        presentWithoutCanvas = original?.hasCanvas?.() ?? null
        copyBlocked = original?.readCanvas() === null
      } finally {
        doc.createElement = createElement
      }
      let missingContext = false
      try {
        doc.createElement = new Proxy(createElement, {
          apply(target, receiver, args) {
            const element = Reflect.apply(target, receiver, args)
            if (args[0] === 'canvas') {
              Object.defineProperty(element, 'getContext', { value: () => null })
            }
            return element
          }
        })
        missingContext = original?.hasCanvas() === true && original.readCanvas() === null
      } finally {
        doc.createElement = createElement
      }
      const materialized = pixel(original?.readCanvas())
      original?.release()

      await place(2, 73, red)
      const row = terminal.buffer.active.baseY + 2
      const old = captureTerminalInlineImageCell(terminal, 0, row)
      await place(2, 74, red)
      const replacementStillPresent = old?.hasCanvas?.() ?? null
      const replaced = pixel(old?.readCanvas())
      old?.release()

      result.textContent = JSON.stringify({
        before,
        previousRow: pixel(addon.getImageAtBufferCell(0, 2)),
        afterTrim,
        afterUnrelatedImage,
        presentWithoutCanvas,
        copyBlocked,
        missingContext,
        materialized,
        replacementStillPresent,
        replaced,
        replacement: pixel(addon.getImageAtBufferCell(0, row))
      })
    } finally {
      detachInlineImages(pane)
      terminal.dispose()
    }
  }
})
