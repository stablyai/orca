import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PiRpcPromptError, preparePiRpcPrompt } from './rpc-prompt'

const JPEG_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
])
const NON_IMAGE = Buffer.from('not an image payload')

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('sends the detected image signature MIME type when the extension mismatches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pi-img-mime-'))
  dirs.push(dir)
  const jpegAsPng = join(dir, 'photo.png')
  await writeFile(jpegAsPng, JPEG_HEADER)

  const prompt = await preparePiRpcPrompt(
    {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'image-ref', path: jpegAsPng }]
    },
    false
  )

  expect(prompt.images).toEqual([
    {
      type: 'image',
      mimeType: 'image/jpeg',
      data: JPEG_HEADER.toString('base64')
    }
  ])
})

it('rejects files whose bytes do not match a supported inline image signature', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pi-img-mime-'))
  dirs.push(dir)
  const corruptPng = join(dir, 'corrupt.png')
  await writeFile(corruptPng, NON_IMAGE)

  await expect(
    preparePiRpcPrompt(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'image-ref', path: corruptPng }]
      },
      false
    )
  ).rejects.toBeInstanceOf(PiRpcPromptError)
})
