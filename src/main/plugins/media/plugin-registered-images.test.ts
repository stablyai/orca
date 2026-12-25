import { describe, expect, it } from 'vitest'
import { PluginRegisteredImages } from './plugin-registered-images'

function fakePng(width: number, height: number, fillByte: number, totalBytes = 64): Uint8Array {
  const buf = Buffer.alloc(Math.max(40, totalBytes), fillByte)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf.writeUInt32BE(0, 33)
  buf.write('IDAT', 37, 'ascii')
  return new Uint8Array(buf)
}

function registered(images: PluginRegisteredImages, pluginKey: string, bytes: Uint8Array): string {
  const result = images.register(pluginKey, bytes)
  if (!result.ok) {
    throw new Error(`refused: ${result.reason}`)
  }
  return result.sha256
}

// A security boundary: the bytes come from an untrusted worker and reach the renderer.
describe('PluginRegisteredImages', () => {
  it('refuses bytes that are not a static image within bounds, before keeping them', () => {
    const images = new PluginRegisteredImages()
    const animated = fakePng(16, 16, 1, 80)
    Buffer.from('acTL', 'ascii').copy(Buffer.from(animated.buffer), 37)

    expect(images.register('a.plugin', new TextEncoder().encode('<svg/>'))).toEqual({
      ok: false,
      reason: 'invalid_image'
    })
    expect(images.register('a.plugin', fakePng(5000, 16, 1))).toEqual({
      ok: false,
      reason: 'invalid_image'
    })
    expect(images.register('a.plugin', animated)).toEqual({ ok: false, reason: 'invalid_image' })
  })

  it('serves an image only to the plugin that registered it, as a copy of its bytes', () => {
    const images = new PluginRegisteredImages()
    const bytes = fakePng(16, 16, 7)
    const sha256 = registered(images, 'a.plugin', bytes)
    bytes.fill(0)

    expect(images.read('b.plugin', sha256)).toBeNull()
    const read = images.read('a.plugin', sha256)
    expect(read?.contentType).toBe('image/png')
    expect(read?.bytes[1]).toBe(0x50)
  })

  it('keeps only the bytes a view covers, not the buffer behind it', () => {
    const images = new PluginRegisteredImages()
    const png = fakePng(16, 16, 3)
    const backing = new Uint8Array(png.byteLength + 1024)
    backing.set(png, 512)
    const sha256 = registered(images, 'a.plugin', backing.subarray(512, 512 + png.byteLength))

    expect(images.read('a.plugin', sha256)?.bytes.byteLength).toBe(png.byteLength)
  })

  it("drops a plugin's least recently shown images past its cap, never another plugin's", () => {
    const images = new PluginRegisteredImages({ pluginMaxBytes: 250, totalMaxBytes: 1000 })
    const first = registered(images, 'a.plugin', fakePng(8, 8, 1, 100))
    const second = registered(images, 'a.plugin', fakePng(8, 8, 2, 100))
    const other = registered(images, 'b.plugin', fakePng(8, 8, 3, 100))
    images.read('a.plugin', first)
    registered(images, 'a.plugin', fakePng(8, 8, 4, 100))

    expect(images.read('a.plugin', first)).not.toBeNull()
    expect(images.read('a.plugin', second)).toBeNull()
    expect(images.read('b.plugin', other)).not.toBeNull()
  })

  it('drops the images of a plugin that is no longer kept, and no others', () => {
    const images = new PluginRegisteredImages()
    const dropped = registered(images, 'a.plugin', fakePng(8, 8, 1))
    const kept = registered(images, 'b.plugin', fakePng(8, 8, 2))
    images.prune((pluginKey) => pluginKey === 'b.plugin')

    expect(images.read('a.plugin', dropped)).toBeNull()
    expect(images.read('b.plugin', kept)).not.toBeNull()
  })
})
