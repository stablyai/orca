import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { readMobileNativeChatVisual } from './mobile-native-chat-visual-read'

vi.mock('../../../i18n/mobile-i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))

it('keeps later visual images available when an older host refuses literal ampersands', async () => {
  const html =
    '<img src="a&amp;amp;b.png"><div style="background:url(a&amp;b.png)"></div><img src="ordinary.png">'
  const legacyParams = z
    .object({
      sessionId: z.string(),
      src: z.string(),
      knownRevision: z.string().optional(),
      offset: z.number().optional(),
      maxBytes: z.number().optional()
    })
    .strict()
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, params) => {
    if (method === 'agentSession.readVisual') {
      return {
        id: 'visual',
        ok: true,
        result: { ok: true, revision: 'a'.repeat(32), html }
      }
    }
    if (!legacyParams.safeParse(params).success) {
      return {
        id: 'image',
        ok: false,
        error: { code: 'invalid_argument', message: 'Unrecognized key: literalAmpersands' }
      }
    }
    return {
      id: 'image',
      ok: true,
      result: {
        ok: true,
        revision: 'b'.repeat(32),
        mimeType: 'image/png',
        sizeBytes: 8,
        offset: 0,
        base64: 'iVBORw0KGgo='
      }
    }
  })
  const client: RpcClient = {
    sendRequest,
    subscribe: vi.fn(() => vi.fn()),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: vi.fn(() => vi.fn()),
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  const visual = await readMobileNativeChatVisual({ client, sessionId: 'chat' }, 'page.html')
  if (visual.kind !== 'ready') {
    throw new Error('visual was not ready')
  }
  expect(visual.html).toMatch(/^<img src="data:image\/svg\+xml;charset=utf-8,/)
  expect(visual.html.split('data:image/png;base64,iVBORw0KGgo=')).toHaveLength(3)
  const images = sendRequest.mock.calls
    .filter(([method]) => method === 'agentSession.readVisualImage')
    .map(([, params]) => params)
  expect(images).toHaveLength(3)
  expect(images[0]).toMatchObject({ src: 'a&amp;b.png', literalAmpersands: true })
  expect(images[1]).not.toHaveProperty('literalAmpersands')
  expect(images[2]).not.toHaveProperty('literalAmpersands')
})
