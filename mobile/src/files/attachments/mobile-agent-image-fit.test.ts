import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_IMAGE_MAX_LONG_EDGE } from '../../../../src/shared/clipboard/clipboard-image'
import {
  LONG_IMAGE_TILE_MIN_WIDTH_PX,
  LONG_IMAGE_TILE_OVERLAP_PX
} from '../../../../src/shared/clipboard/long-image-tiles'

// jsdom-less project: stand in the page's Image and canvas so the real fit runs end to end.
const draws: {
  sx: number
  sy: number
  sw: number
  sh: number
  dw: number
  dh: number
}[] = []
const canvases: { width: number; height: number }[] = []
const imageSrcs: string[] = []
let naturalSize = { width: 1080, height: 9200 }

function installPageStubs(): void {
  draws.length = 0
  canvases.length = 0
  imageSrcs.length = 0
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 0
      naturalHeight = 0
      #src = ''
      set src(value: string) {
        this.#src = value
        imageSrcs.push(value)
        this.naturalWidth = value ? naturalSize.width : 0
        this.naturalHeight = value ? naturalSize.height : 0
      }
      get src(): string {
        return this.#src
      }
      async decode(): Promise<void> {}
    }
  )
  const context = {
    fillStyle: '',
    fillRect: () => {},
    imageSmoothingQuality: '',
    drawImage: (
      _image: unknown,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      _dx: number,
      _dy: number,
      dw: number,
      dh: number
    ) => {
      draws.push({ sx, sy, sw, sh, dw, dh })
    }
  }
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => context,
        // 24 base64 chars stays far under AGENT_IMAGE_MAX_BYTES, so no retry shrinking happens.
        toDataURL: () => 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAAAAAA'
      }
      canvases.push(canvas)
      return canvas
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// A PNG signature keeps the passthrough path from short-circuiting; the base64 below is opaque to it.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('fitMobileAgentImageBase64Sources', () => {
  it('tiles a 1080x9200 screenshot instead of collapsing it to a 235 px strip (#52258)', async () => {
    installPageStubs()
    const { fitMobileAgentImageBase64Sources } = await import('./mobile-agent-image-fit')
    const sources = await fitMobileAgentImageBase64Sources(PNG_BASE64)
    expect(sources.length).toBeGreaterThan(1)
    // Every tile keeps the source width: the regression was the width, not the height.
    for (const draw of draws) {
      expect(draw.sw).toBe(1080)
      expect(draw.dw).toBe(1080)
      expect(draw.sh).toBeLessThanOrEqual(AGENT_IMAGE_MAX_LONG_EDGE)
      expect(draw.sh).toBeGreaterThan(0)
    }
    // Tiles start at the top and step down by less than their height, so neighbours overlap.
    expect(draws[0].sy).toBe(0)
    for (const [index, draw] of draws.entries()) {
      if (index === 0) {
        continue
      }
      expect(draw.sy).toBe(draws[index - 1].sy + draws[index - 1].sh - LONG_IMAGE_TILE_OVERLAP_PX)
    }
    // The last tile reaches the bottom of the image.
    expect(draws.at(-1)!.sy + draws.at(-1)!.sh).toBe(9200)
    expect(1080).toBeGreaterThanOrEqual(LONG_IMAGE_TILE_MIN_WIDTH_PX)
  })

  it('keeps a normal phone screenshot as one image, scaled as before', async () => {
    naturalSize = { width: 1170, height: 2532 }
    installPageStubs()
    const { fitMobileAgentImageBase64Sources } = await import('./mobile-agent-image-fit')
    const sources = await fitMobileAgentImageBase64Sources(PNG_BASE64)
    expect(sources).toHaveLength(1)
    expect(draws).toHaveLength(1)
    expect(draws[0]).toMatchObject({ sx: 0, sy: 0, sw: 1170, sh: 2532, dw: 924, dh: 2000 })
    naturalSize = { width: 1080, height: 9200 }
  })

  it('scales the entire tall screenshot for terminal paste and photos', async () => {
    installPageStubs()
    const { fitMobileAgentImageBase64, fitMobileAgentImage } =
      await import('./mobile-agent-image-fit')
    await fitMobileAgentImageBase64(PNG_BASE64)
    await fitMobileAgentImage({ base64: PNG_BASE64 })
    expect(draws).toHaveLength(2)
    for (const draw of draws) {
      expect(draw).toMatchObject({ sx: 0, sy: 0, sw: 1080, sh: 9200, dw: 235, dh: 2000 })
    }
  })

  it('clears the original URI on every tile and releases canvas and image memory', async () => {
    installPageStubs()
    const { fitMobileAgentImages } = await import('./mobile-agent-image-fit')
    const fitted = await fitMobileAgentImages({
      base64: PNG_BASE64,
      mime: 'image/png',
      uri: 'file:///uncut-long-screenshot.png'
    })
    expect(fitted).toHaveLength(5)
    for (const tile of fitted) {
      expect(tile.uri).toBeUndefined()
      expect(tile.mime).toBe('image/jpeg')
    }
    expect(canvases).toHaveLength(5)
    for (const canvas of canvases) {
      expect(canvas.width).toBe(0)
      expect(canvas.height).toBe(0)
    }
    expect(imageSrcs.at(-1)).toBe('')
  })

  it('stops before drawing any tile canvas when cancelled during decode', async () => {
    installPageStubs()
    let active = true
    const OriginalImage = globalThis.Image
    vi.stubGlobal(
      'Image',
      class extends OriginalImage {
        override async decode(): Promise<void> {
          active = false
        }
      }
    )
    const { fitMobileAgentImages } = await import('./mobile-agent-image-fit')
    const fitted = await fitMobileAgentImages({ base64: PNG_BASE64 }, 20, () => active)
    expect(fitted).toEqual([])
    expect(draws).toHaveLength(0)
    expect(canvases).toHaveLength(0)
    expect(imageSrcs.at(-1)).toBe('')
  })

  it('yields to the task queue between tiles so a queued cancellation stops remaining encodes', async () => {
    installPageStubs()
    let active = true
    const OriginalCreate = document.createElement.bind(document)
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        const canvas = OriginalCreate(tag)
        if (canvases.length === 1) {
          setTimeout(() => {
            active = false
          }, 0)
        }
        return canvas
      }
    })
    const { fitMobileAgentImages } = await import('./mobile-agent-image-fit')
    const fitted = await fitMobileAgentImages({ base64: PNG_BASE64 }, 20, () => active)
    expect(fitted).toEqual([])
    expect(draws).toHaveLength(1)
    expect(canvases).toHaveLength(1)
    expect(canvases[0]!.width).toBe(0)
    expect(canvases[0]!.height).toBe(0)
  })

  it('checks the remaining message slots before decoding or encoding tiles', async () => {
    installPageStubs()
    const { fitMobileAgentImages, MobileImageCountError } = await import('./mobile-agent-image-fit')
    await expect(fitMobileAgentImages({ base64: PNG_BASE64 }, 4)).rejects.toBeInstanceOf(
      MobileImageCountError
    )
    expect(draws).toHaveLength(0)
    await expect(fitMobileAgentImages({ base64: PNG_BASE64 }, 0)).rejects.toBeInstanceOf(
      MobileImageCountError
    )
    expect(draws).toHaveLength(0)
  })
})
