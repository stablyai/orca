import { beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { readNativeChatVisualImages } from '../../../../../../shared/native-chat/visuals/native-chat-visual-image-loading'
import { nativeChatVisualImageCall } from './native-chat-visual-read-client'

const rpc = vi.hoisted(() => ({
  call: vi.fn<(target: unknown, method: string, params: unknown) => Promise<unknown>>()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc.call }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))

const legacyParams = z
  .object({
    sessionId: z.string(),
    src: z.string(),
    knownRevision: z.string().optional(),
    offset: z.number().optional(),
    maxBytes: z.number().optional()
  })
  .strict()
const image = {
  ok: true,
  revision: 'a'.repeat(32),
  mimeType: 'image/png',
  sizeBytes: 8,
  offset: 0,
  base64: 'iVBORw0KGgo='
}

beforeEach(() => {
  rpc.call.mockReset()
})

it('keeps reading ordinary images after an older strict host refuses literal ampersands', async () => {
  rpc.call.mockImplementation(async (_target, _method, params) => {
    if (!legacyParams.safeParse(params).success) {
      throw Object.assign(new Error('Unrecognized key: literalAmpersands'), {
        code: 'invalid_argument'
      })
    }
    return image
  })
  const images = await readNativeChatVisualImages({
    html: '<img src="a&amp;amp;b.png"><div style="background:url(a&amp;b.png)"></div><img src="ordinary.png">',
    call: nativeChatVisualImageCall({ kind: 'local' }, { sessionId: 'chat' }),
    previous: () => undefined,
    wanted: () => true
  })
  if (images === 'abandoned') {
    throw new Error('abandoned')
  }
  expect(images.reads.get('a&amp;b.png')).toEqual({ ok: false, reason: 'unavailable' })
  expect(images.reads.get('a&b.png')).toMatchObject({ ok: true })
  expect(images.reads.get('ordinary.png')).toMatchObject({ ok: true })
  const calls = rpc.call.mock.calls.map(([, , params]) => params)
  expect(calls).toHaveLength(3)
  expect(calls[0]).toMatchObject({ src: 'a&amp;b.png', literalAmpersands: true })
  expect(calls[1]).not.toHaveProperty('literalAmpersands')
  expect(calls[2]).not.toHaveProperty('literalAmpersands')
})

it('keeps a transport failure distinct from an unsupported literal source', async () => {
  rpc.call.mockRejectedValue(new Error('connection lost'))
  const call = nativeChatVisualImageCall({ kind: 'local' }, { sessionId: 'chat' })
  expect(await call({ src: 'a&amp;b.png', literalAmpersands: true })).toBe('unreachable')
})
