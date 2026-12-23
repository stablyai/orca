import { describe, expect, it, vi } from 'vitest'
import { pluginShaImageUrl } from '../../../shared/plugins/images/plugin-image-url'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))

const { createPluginImageRequestHandler } = await import('./plugin-image-protocol')

describe('createPluginImageRequestHandler', () => {
  it('answers a Range request for a video/* asset with only the requested bytes', async () => {
    const handler = createPluginImageRequestHandler({
      cache: { get: async () => ({ bytes: Buffer.from('0123456789'), mimeType: 'video/mp4' }) },
      findValidPlugin: () => null,
      findApprovedPlugin: () => null
    })
    const response = await handler(
      new Request(pluginShaImageUrl('a'.repeat(64)), { headers: { Range: 'bytes=4-' } })
    )
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 4-9/10')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await response.text()).toBe('456789')
  })

  it('serves a listed catalog image the cache lacks from the catalog loader', async () => {
    const sha256 = 'b'.repeat(64)
    const loadCatalogImage = vi.fn(async () => ({
      bytes: Buffer.from('png'),
      mimeType: 'image/png'
    }))
    const handler = createPluginImageRequestHandler({
      cache: { get: async () => null },
      loadCatalogImage,
      findValidPlugin: () => null,
      findApprovedPlugin: () => null
    })
    const response = await handler(new Request(pluginShaImageUrl(sha256)))
    expect(loadCatalogImage).toHaveBeenCalledWith(sha256)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('image/png')
  })
})
