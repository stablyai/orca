import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatSubscriptionFrame } from '../../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { getNativeChatSessionTransport } from './native-chat-session-transport'

type RuntimeSubscribeArgs = { params?: { capabilities?: Record<string, unknown> } }
type RuntimeSubscribeCallbacks = {
  onResponse: (response: { ok: true; result: unknown }) => void
}

function row(text: string): NativeChatMessage {
  return {
    id: 'opencode:1',
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: 1_700_000_000_000,
    source: 'transcript'
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runtime native chat transport', () => {
  it('asks for in-place updates and forwards an updated frame unchanged', async () => {
    const calls: { args: RuntimeSubscribeArgs; callbacks: RuntimeSubscribeCallbacks }[] = []
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          subscribe: async (args: RuntimeSubscribeArgs, callbacks: RuntimeSubscribeCallbacks) => {
            calls.push({ args, callbacks })
            return { unsubscribe: () => {} }
          }
        }
      }
    })
    const frames: NativeChatSubscriptionFrame[] = []
    const close = getNativeChatSessionTransport('env-1').subscribe(
      { subscriptionId: 'sub-1', agent: 'opencode', sessionId: 's' },
      (frame) => frames.push(frame)
    )
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    const updated = { type: 'updated', messages: [row('streamed further')] }
    calls[0]?.callbacks.onResponse({ ok: true, result: updated })

    expect(calls[0]?.args.params?.capabilities).toMatchObject({ transcriptInPlaceUpdates: 1 })
    expect(frames).toEqual([updated])
    close()
  })
})
