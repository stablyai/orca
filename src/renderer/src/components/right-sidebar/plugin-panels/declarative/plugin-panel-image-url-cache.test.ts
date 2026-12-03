import { describe, expect, it } from 'vitest'
import { PluginPanelImageUrlCache } from './plugin-panel-image-url-cache'

// A state-machine invariant: a revoked URL blanks the image that shows it, and a cache that frees
// nothing keeps every image of the session in memory.
describe('PluginPanelImageUrlCache', () => {
  it('frees the least recently used URL nothing shows, and never one still shown', async () => {
    const revoked: string[] = []
    const cache = new PluginPanelImageUrlCache(
      async (path) => `blob:${path}`,
      (url) => revoked.push(url),
      2
    )
    const shown = cache.load('shown')
    const old = cache.load('old')
    await Promise.all([shown, old])
    cache.release('old', old)

    expect(await cache.load('new')).toBe('blob:new')
    expect(revoked).toEqual(['blob:old'])
    // Both slots are in use now: the next image still loads, and nothing is revoked for it.
    const extra = cache.load('extra')
    expect(await extra).toBe('blob:extra')
    expect(revoked).toEqual(['blob:old'])
    // Past the cap, a URL goes as soon as nothing shows it.
    cache.release('extra', extra)
    await extra
    expect(revoked).toEqual(['blob:old', 'blob:extra'])
  })

  it('ignores a release that belongs to an entry already replaced', async () => {
    const answers: (string | null)[] = [null, 'blob:again', 'blob:other']
    const revoked: string[] = []
    const cache = new PluginPanelImageUrlCache(
      async () => answers.shift() ?? null,
      (url) => revoked.push(url),
      1
    )
    const missing = cache.load('picture')
    await missing
    const again = cache.load('picture')
    await again
    cache.release('picture', missing)

    expect(await cache.load('other')).toBe('blob:other')
    expect(revoked).toEqual([])
  })
})
