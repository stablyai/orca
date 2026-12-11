// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ImageViewer from './ImageViewer'

const PNG_DATA_URL = 'data:image/png;base64,AAAA'

// Rasterizing needs a real canvas; the menu's wiring to the clipboard is what is under test.
vi.mock('./image-png-export', () => ({
  imageClipboardPngDataUrl: vi.fn(async () => PNG_DATA_URL)
}))

const writeClipboardImage = vi.fn(async () => {})

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardImage } }
  })
})

afterEach(() => {
  cleanup()
  writeClipboardImage.mockClear()
})

it('copies the image from the editor viewer’s right-click menu', async () => {
  // An SVG carries its own size, so the viewer knows it without a decoded <img>.
  render(
    <ImageViewer
      svgSource='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>'
      filePath="/workspace/logo.svg"
      mimeType="image/svg+xml"
    />
  )

  fireEvent.contextMenu(screen.getByTestId('pan-zoom-image-canvas'))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Image' }))

  await waitFor(() => expect(writeClipboardImage).toHaveBeenCalledWith(PNG_DATA_URL))
})
