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
let naturalSize = { width: 1080, height: 9200 }

function installPageStubs(): void {
  draws.length = 0
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 0
      naturalHeight = 0
      #src = ''
      set src(value: string) {
        this.#src = value
        this.naturalWidth = naturalSize.width
        this.naturalHeight = naturalSize.height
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
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => context,
      // 24 base64 chars stays far under AGENT_IMAGE_MAX_BYTES, so no retry shrinking happens.
      toDataURL: () => 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAAAAAA'
    })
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

  it('declines a 1080x9200 bot draft photo that cannot fit one readable chip', async () => {
    installPageStubs()
    const { fitMobileBotDraftImage } = await import('./mobile-agent-image-fit')
    await expect(fitMobileBotDraftImage({ base64: PNG_BASE64 })).rejects.toThrow(
      'Clipboard image is too large'
    )
    expect(draws).toHaveLength(0)
  })

  it('checks the remaining message slots before encoding tiles', async () => {
    installPageStubs()
    const { fitMobileAgentImages, MobileImageCountError } = await import('./mobile-agent-image-fit')
    await expect(fitMobileAgentImages({ base64: PNG_BASE64 }, 4)).rejects.toBeInstanceOf(
      MobileImageCountError
    )
    expect(draws).toHaveLength(0)
  })
})
