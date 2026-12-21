// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { dispatchNativeChatStructuredComposerText } from './native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

describe('dispatchNativeChatStructuredComposerText voice-call guard', () => {
  it('does not treat an interaction-mode prompt of "/call" as a top-level voice call', async () => {
    const dispatchCommand = vi.fn().mockResolvedValue({
      handled: true,
      accepted: true,
      error: null
    })
    const send = vi.fn().mockResolvedValue(true)
    const stub = {
      sessionId: 'chat-1',
      voiceCalls: true,
      optionSnapshot: [],
      dispatchCommand,
      send,
      onError: vi.fn(),
      capturePresentation: () => () => true
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatchNativeChatStructuredComposerText reads only these fields for an interaction-mode send.
    const transport = stub as unknown as NativeChatStructuredComposerTransport

    const result = await dispatchNativeChatStructuredComposerText(transport, '/call', [], [], {
      interactionModeCommand: '/plan'
    })
    expect(result).toEqual({ accepted: true, error: null, revealsTranscript: true })
    expect(dispatchCommand).toHaveBeenCalledWith('/plan', undefined, { requireConfirmed: true })
    expect(send).toHaveBeenCalledWith('/call', [])
  })
})
