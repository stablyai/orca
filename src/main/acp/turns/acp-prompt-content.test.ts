import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AcpPromptContentError, acpPromptBlocks } from './acp-prompt-content'

const JPEG_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
])
const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])
const WEBP_HEADER = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'latin1')
const NON_IMAGE = Buffer.from('not an image payload')

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-img-mime-'))
  dirs.push(dir)
  return dir
}

it('reports the detected file-signature MIME type when the extension does not match', async () => {
  const dir = await makeTempDir()
  const jpegAsPng = join(dir, 'photo.png')
  const pngAsJpg = join(dir, 'shot.jpg')
  const webpAsPng = join(dir, 'banner.png')
  await Promise.all([
    writeFile(jpegAsPng, JPEG_HEADER),
    writeFile(pngAsJpg, PNG_HEADER),
    writeFile(webpAsPng, WEBP_HEADER)
  ])

  const blocks = await acpPromptBlocks(
    {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'image-ref', path: jpegAsPng },
        { type: 'image-ref', path: pngAsJpg },
        { type: 'image-ref', path: webpAsPng }
      ]
    },
    true
  )

  expect(blocks.map((block) => (block.type === 'image' ? block.mimeType : block.type))).toEqual([
    'image/jpeg',
    'image/png',
    'image/webp'
  ])
})

it('falls back to a file reference when a local image file lacks a supported signature', async () => {
  const dir = await makeTempDir()
  const corruptPng = join(dir, 'corrupt.png')
  await writeFile(corruptPng, NON_IMAGE)

  const blocks = await acpPromptBlocks(
    {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'image-ref', path: corruptPng }]
    },
    true
  )

  expect(blocks[0]?.type).toBe('text')
})

it('sniffs data URL headers and rejects unsupported payloads', async () => {
  const [jpegBlock] = await acpPromptBlocks(
    {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'image-ref', url: `data:image/png;base64,${JPEG_HEADER.toString('base64')}` }
      ]
    },
    true
  )
  expect(jpegBlock).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })

  await expect(
    acpPromptBlocks(
      {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'image-ref', url: `data:image/png;base64,${NON_IMAGE.toString('base64')}` }
        ]
      },
      true
    )
  ).rejects.toBeInstanceOf(AcpPromptContentError)
})
