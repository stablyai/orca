import { expect, it } from 'vitest'
import { renderChatBlock } from './plugin-chat-block'

const input = { source: '<img src="https://example.org"> ✓', language: 'timeline', dark: true }

// (import "env" "memory" (memory 256 256)) and env.text, then render calls text(ptr,len,dark).
const echo = Uint8Array.from(
  atob(
    'AGFzbQEAAAABDwJgA39/fwBgBX9/f39/AAIdAgNlbnYGbWVtb3J5AgGAAoACA2VudgR0ZXh0AAADAgEBBwoBBnJlbmRlcgABCgwBCgAgACABIAIQAAs='
  ),
  (c) => c.charCodeAt(0)
)

it('returns only typed text and enforces the UTF-8 byte limit before executing', async () => {
  await expect(renderChatBlock({ ...input, module: echo })).resolves.toEqual({
    runs: [{ text: '<img src="https://example.org"> ✓', tone: 1, endByte: 35 }]
  })
  await expect(
    renderChatBlock({ ...input, module: echo, source: 'λ'.repeat(32769) })
  ).rejects.toThrow('Block too large')
})

it('rejects valid modules that allocate their own memory or table', async () => {
  const header = [0, 97, 115, 109, 1, 0, 0, 0]
  for (const section of [
    [5, 3, 1, 0, 1],
    [4, 4, 1, 112, 0, 1]
  ]) {
    const module = new Uint8Array([...header, ...section])
    await expect(renderChatBlock({ ...input, module })).rejects.toThrow(
      'Use only the supplied memory'
    )
  }
})
