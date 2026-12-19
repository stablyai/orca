// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { renderChatBlock } from './plugin-chat-block'

const input = { source: '<img src="https://example.org"> ✓', language: 'timeline', dark: true }

function wasm(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}

// render calls env.text(ptr, len, dark) with the supplied memory.
const echo = wasm(
  'AGFzbQEAAAABDwJgA39/fwBgBX9/f39/AAIdAgNlbnYGbWVtb3J5AgGAAoACA2VudgR0ZXh0AAADAgEBBwoBBnJlbmRlcgABCgwBCgAgACABIAIQAAs='
)

it('returns only typed text and enforces the UTF-8 byte limit before executing', async () => {
  await expect(renderChatBlock({ ...input, module: echo })).resolves.toEqual({
    runs: [{ text: '<img src="https://example.org"> ✓', tone: 1, endByte: 35 }]
  })
  await expect(
    renderChatBlock({ ...input, module: echo, source: 'λ'.repeat(32769) })
  ).rejects.toThrow('Block too large')
})

it('bounds image dimensions and total pixels independently', async () => {
  // render calls env.image(0, len, dark ? 1024 : 1).
  const module = wasm(
    'AGFzbQEAAAABDwJgA39/fwBgBX9/f39/AAIeAgNlbnYGbWVtb3J5AgGAAoACA2VudgVpbWFnZQAAAwIBAQcKAQZyZW5kZXIAAQoSARAAQQAgAUGACEEBIAIbEAAL'
  )
  const image = (width: number, dark: boolean) =>
    renderChatBlock({ ...input, module, source: 'x'.repeat(width), dark })
  await expect(image(1024, true)).resolves.toMatchObject({ image: { width: 1024, height: 1024 } })
  await expect(image(1025, true)).rejects.toThrow('Invalid image preview')
  await expect(image(2049, false)).rejects.toThrow('Invalid image preview')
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
