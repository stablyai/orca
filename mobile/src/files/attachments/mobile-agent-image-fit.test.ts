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
    expect(draws[0]).toMatchObject({ sx: 0, sy: 0 })
    naturalSize = { width: 1080, height: 9200 }
  })

  it('the old single-image export no longer reports a 235 px wide strip', async () => {
    installPageStubs()
    const { fitMobileAgentImageBase64 } = await import('./mobile-agent-image-fit')
    await fitMobileAgentImageBase64(PNG_BASE64)
    // Before the fix this drew one 235x2000 image; the first tile now keeps all 1080 px.
    expect(draws[0]).toMatchObject({ sx: 0, sy: 0, sw: 1080 })
    expect(draws[0].dw).toBeGreaterThanOrEqual(LONG_IMAGE_TILE_MIN_WIDTH_PX)
  })
})
