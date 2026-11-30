import { expect, it } from 'vitest'
import { crc32 } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { fitAgentImageBytes } from './agent-image-fit'

// The real 7.7 MP codec fixture can exceed the default timeout on shared runners.
it('fits a retina screenshot within the byte and pixel limits while preserving alpha', async () => {
  const image = new PNG({ width: 3456, height: 2234 })
  let value = 123456789
  for (let i = 0; i < image.data.length; i += 4) {
    value ^= value << 13
    value ^= value >>> 17
    value ^= value << 5
    image.data[i] = value & 255
    image.data[i + 1] = (value >>> 8) & 255
    image.data[i + 2] = (value >>> 16) & 255
    image.data[i + 3] = 128
  }
  const original = PNG.sync.write(image)
  expect(original.byteLength).toBeGreaterThan(5 * 1024 * 1024)
  const fitted = await fitAgentImageBytes(original)
  expect(fitted).not.toBeNull()
  expect(fitted!.byteLength).toBeLessThanOrEqual(3932160)
  const decoded = PNG.sync.read(Buffer.from(fitted!))
  expect(decoded.width).toBeLessThanOrEqual(2000)
  expect(decoded.height).toBeLessThanOrEqual(2000)
  expect(decoded.data[3]).toBe(128)
}, 30_000)

it('keeps small images and leaves sources beyond the safe decode budget to the provider', async () => {
  const small = PNG.sync.write(new PNG({ width: 2, height: 2 }))
  expect(await fitAgentImageBytes(small)).toBeNull()
  const oversized = Buffer.alloc(4 * 1024 * 1024)
  small.copy(oversized)
  oversized.writeUInt32BE(100_000, 16)
  oversized.writeUInt32BE(100_000, 20)
  oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29)
  expect(await fitAgentImageBytes(oversized)).toBeNull()
})

it('preserves the original instead of fitting a GIF to its first frame', async () => {
  const gif = await readFile(
    new URL('../../../../resources/onboarding/feature-wall/tile-07.gif', import.meta.url)
  )
  const oversized = Buffer.concat([gif, Buffer.alloc(4 * 1024 * 1024)])
  await expect(fitAgentImageBytes(oversized)).resolves.toBeNull()
})
