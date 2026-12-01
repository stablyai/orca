import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { cursorQuotaRetryBlocks } from './cursor-quota-retry-blocks'

it('retries the original text and images instead of a sliced text-only prompt', () => {
  const text = 'a'.repeat(9000)
  const path = join(tmpdir(), 'shot.png')
  expect(
    cursorQuotaRetryBlocks([
      { type: 'text', text },
      { type: 'image', data: 'abc', mimeType: 'image/png', uri: pathToFileURL(path).href },
      { type: 'audio', data: 'nope', mimeType: 'audio/wav' }
    ])
  ).toEqual([
    { type: 'text', text },
    { type: 'image-ref', path }
  ])
})

it('uses the continuation sentence only when the prompt had no text or image', () => {
  expect(cursorQuotaRetryBlocks([])).toEqual([
    { type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
  ])
})
