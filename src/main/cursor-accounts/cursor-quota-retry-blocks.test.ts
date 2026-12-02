import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { cursorQuotaRetryBlocks } from './cursor-quota-retry-blocks'

it('retries the original text and images instead of a sliced text-only prompt', async () => {
  const text = 'a'.repeat(9000)
  const path = join(tmpdir(), 'shot.png')
  await expect(
    cursorQuotaRetryBlocks([
      { type: 'text', text },
      { type: 'image', data: 'abc', mimeType: 'image/png', uri: pathToFileURL(path).href },
      { type: 'audio', data: 'nope', mimeType: 'audio/wav' }
    ])
  ).resolves.toEqual([
    { type: 'text', text },
    { type: 'image-ref', path }
  ])
})

it('keeps a pasted image that has bytes and no file address', async () => {
  const data = Buffer.from('png-bytes').toString('base64')
  const blocks = await cursorQuotaRetryBlocks([{ type: 'image', mimeType: 'image/png', data }])
  const block = blocks[0]
  expect(block).toMatchObject({ type: 'image-ref' })
  if (block?.type !== 'image-ref' || !('path' in block)) {
    throw new Error('expected a file image')
  }
  await expect(readFile(block.path)).resolves.toEqual(Buffer.from('png-bytes'))
  await rm(block.path)
})

it('uses the continuation sentence only when the prompt had no text or image', async () => {
  await expect(cursorQuotaRetryBlocks([])).resolves.toEqual([
    { type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
  ])
})
