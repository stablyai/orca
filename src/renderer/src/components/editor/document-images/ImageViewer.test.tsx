// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../../shared/clipboard/clipboard-image'
import ImageViewer from './ImageViewer'

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const ONE_BY_ONE_PNG_BYTES = Uint8Array.from(atob(ONE_BY_ONE_PNG_BASE64), (c) => c.charCodeAt(0))
const MEDIA_URL = 'orca-media://file/grant-token?revision=1'

const writeClipboardImage = vi.fn(async () => {})
const readPreviewRange = vi.fn(
  async ({ offset, length }: { url: string; offset: number; length: number }) => ({
    bytes: ONE_BY_ONE_PNG_BYTES.slice(offset, offset + length),
    version: 'v1'
  })
)

const originalFetch = globalThis.fetch
const originalDecode = HTMLImageElement.prototype.decode
const originalNaturalWidth = Object.getOwnPropertyDescriptor(
  HTMLImageElement.prototype,
  'naturalWidth'
)
const originalNaturalHeight = Object.getOwnPropertyDescriptor(
  HTMLImageElement.prototype,
  'naturalHeight'
)

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: { writeClipboardImage },
      fs: { readPreviewRange }
    }
  })
  // Chromium refuses fetch() on orca-media:// because the scheme has no fetch/CORS privileges.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
  )
  // happy-dom does not decode blob: images; report 1x1 so convertImageBlobToPng runs unmodified.
  HTMLImageElement.prototype.decode = async function () {}
  Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {
    configurable: true,
    get() {
      return 1
    }
  })
  Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', {
    configurable: true,
    get() {
      return 1
    }
  })
})

afterEach(() => {
  cleanup()
  writeClipboardImage.mockClear()
  readPreviewRange.mockClear()
  vi.stubGlobal('fetch', originalFetch)
  HTMLImageElement.prototype.decode = originalDecode
  if (originalNaturalWidth) {
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', originalNaturalWidth)
  } else {
    Reflect.deleteProperty(HTMLImageElement.prototype, 'naturalWidth')
  }
  if (originalNaturalHeight) {
    Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', originalNaturalHeight)
  } else {
    Reflect.deleteProperty(HTMLImageElement.prototype, 'naturalHeight')
  }
})

it('copies an orca-media PNG from the editor viewer’s right-click menu', async () => {
  render(<ImageViewer src={MEDIA_URL} filePath="/workspace/logo.png" mimeType="image/png" />)

  fireEvent.load(screen.getByAltText('logo.png'))
  fireEvent.contextMenu(screen.getByTestId('pan-zoom-image-canvas'))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Image' }))

  await waitFor(() =>
    expect(writeClipboardImage).toHaveBeenCalledWith(
      `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`
    )
  )
  expect(readPreviewRange).toHaveBeenCalledWith(
    expect.objectContaining({ url: MEDIA_URL, offset: 0 })
  )
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

it('refuses an oversized orca-media PNG without writing to the clipboard', async () => {
  const oversized = new Uint8Array(4 * 1024 * 1024)
  readPreviewRange.mockImplementation(async ({ length }) => ({
    bytes: oversized.subarray(0, Math.min(length, oversized.byteLength)),
    version: 'v1'
  }))

  render(<ImageViewer src={MEDIA_URL} filePath="/workspace/huge.png" mimeType="image/png" />)

  fireEvent.load(screen.getByAltText('huge.png'))
  fireEvent.contextMenu(screen.getByTestId('pan-zoom-image-canvas'))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Image' }))

  await waitFor(() =>
    expect(readPreviewRange.mock.calls.length).toBeGreaterThanOrEqual(
      Math.ceil((CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1) / oversized.byteLength)
    )
  )
  expect(writeClipboardImage).not.toHaveBeenCalled()
})
