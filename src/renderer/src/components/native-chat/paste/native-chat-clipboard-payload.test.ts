// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { readClipboardPasteText } from './native-chat-clipboard-payload'

function stubRead(): void {
  vi.stubGlobal('api', {
    ui: {
      readClipboardPasteContent: async () => ({
        text: 'a\tb\nc\td',
        filePaths: [],
        linkHtml: '<table></table>',
        hasImage: true,
        imageProbeError: 'probe failed'
      })
    }
  })
}

afterEach(() => vi.unstubAllGlobals())

it('inserts the table without the image or its probe error', async () => {
  stubRead()
  expect(await readClipboardPasteText(1000)).toMatchObject({
    text: '| a | b |\n| --- | --- |\n| c | d |',
    hasImage: false,
    imageProbeError: undefined
  })
})

it('keeps the TSV, image and probe error when the Markdown exceeds maxBytes', async () => {
  stubRead()
  expect(await readClipboardPasteText(20)).toMatchObject({
    text: 'a\tb\nc\td',
    hasImage: true,
    imageProbeError: 'probe failed'
  })
})
