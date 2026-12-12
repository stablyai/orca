// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateOpenInAppIconHeader } from '../../../../../shared/editor/launch/open-in-app-icon-pick'
import { encodeBrowserImageBytesToOpenInIconPng } from './open-in-app-icon-encode'

const VALID_1X1_PNG_BYTES = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC'
  ),
  (char) => char.charCodeAt(0)
)

describe('encodeBrowserImageBytesToOpenInIconPng pre-decode validation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects oversized raster headers and spoofed payloads before creating an object URL', async () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL')

    const oversized8192Png = new Uint8Array(VALID_1X1_PNG_BYTES)
    const view = new DataView(oversized8192Png.buffer)
    view.setUint32(16, 8192)
    view.setUint32(20, 8192)

    const svgSpoof = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')

    await expect(
      encodeBrowserImageBytesToOpenInIconPng(oversized8192Png, 'image/png')
    ).resolves.toBeNull()
    await expect(encodeBrowserImageBytesToOpenInIconPng(svgSpoof, 'image/png')).resolves.toBeNull()
    expect(createObjectUrlSpy).not.toHaveBeenCalled()

    expect(validateOpenInAppIconHeader(oversized8192Png, 'png')).toMatchObject({
      ok: false,
      errorCode: 'undecodable'
    })
    expect(validateOpenInAppIconHeader(svgSpoof, 'png')).toMatchObject({
      ok: false,
      errorCode: 'unsupportedFormat'
    })
  })
})
