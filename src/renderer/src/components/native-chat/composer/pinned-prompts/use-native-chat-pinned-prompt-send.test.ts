// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useNativeChatPinnedPromptSend } from './use-native-chat-pinned-prompt-send'

function chat(
  overrides: Partial<NativeChatStructuredComposerTransport> = {},
  agent: AgentType = 'claude'
) {
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    optionsSurface: {
      getSnapshot: () => [],
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    sessionId: 'session',
    runtimeEnvironmentId: null,
    send: vi.fn(() => true),
    dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null })),
    onError: vi.fn(),
    optionSnapshot: [],
    runtime: 'local',
    ...overrides
  }
  const { result, rerender } = renderHook(
    (shown: NativeChatStructuredComposerTransport) => useNativeChatPinnedPromptSend(agent, shown),
    { initialProps: transport }
  )
  const showNextChat = () => rerender({ ...transport, sessionId: 'next-chat' })
  return { transport, press: result.current, showNextChat }
}

describe('useNativeChatPinnedPromptSend', () => {
  it("sends the prompt as its own message, leaving the message box's text to the person", async () => {
    const { transport, press } = chat()
    await press('/weekly-timecard')
    expect(transport.send).toHaveBeenCalledExactlyOnceWith(
      '/weekly-timecard',
      [],
      expect.objectContaining({ callerKeepsText: true })
    )
  })

  it('takes a second press only once the first has landed', async () => {
    let land: (accepted: boolean) => void = () => {}
    const send = vi.fn(() => new Promise<boolean>((resolve) => (land = resolve)))
    const { press } = chat({ send })
    const first = press('/board-log')
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await press('/board-log')
    expect(send).toHaveBeenCalledOnce()
    land(true)
    await first
    void press('/board-log')
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  })

  it('sends nothing while the chat is held, and says why', async () => {
    const { transport, press } = chat({ sendBlockedReason: 'Reconnecting' })
    await press('/board-log')
    expect(transport.send).not.toHaveBeenCalled()
    expect(transport.dispatchCommand).not.toHaveBeenCalled()
    expect(transport.onError).toHaveBeenCalledWith('Reconnecting')
  })

  it('can press again after a send that failed', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('lost')).mockReturnValue(true)
    const { transport, press } = chat({ send })
    await press('/board-log')
    expect(transport.onError).toHaveBeenLastCalledWith(expect.any(String), expect.anything())
    await press('/board-log')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('says so when the host turns the message away after the chat took it', async () => {
    const { transport, press } = chat()
    await press('/board-log')
    expect(transport.onError).toHaveBeenLastCalledWith(null, undefined)
    const request = vi.mocked(transport.send).mock.calls[0]?.[2]
    request?.onSettled?.('recorded')
    expect(transport.onError).toHaveBeenCalledOnce()
    request?.onSettled?.('returned')
    expect(transport.onError).toHaveBeenLastCalledWith(expect.stringMatching(/\S/))
  })

  it('leaves the next chat its own error when the last chat turns a prompt away late', async () => {
    const { transport, press, showNextChat } = chat()
    await press('/board-log')
    vi.mocked(transport.onError).mockClear()
    showNextChat()
    vi.mocked(transport.send).mock.calls[0]?.[2]?.onSettled?.('returned')
    expect(transport.onError).not.toHaveBeenCalled()
  })

  it.each([
    ['steer', true, true],
    ['steer', false, undefined],
    ['queue', true, undefined]
  ] as const)(
    'waits for a busy agent whatever typed follow-ups do: %s, choice %s',
    async (action, offersChoice, alternate) => {
      const { transport, press } = chat({ sendFollowUp: { action, offersChoice } })
      await press('/board-log')
      expect(vi.mocked(transport.send).mock.calls[0]?.[2]?.alternate).toBe(alternate)
    }
  )

  it('sends nothing before the chat has opened, when its launch would take the text', async () => {
    const { transport, press } = chat({ sessionPending: true })
    await press('/board-log')
    expect(transport.send).not.toHaveBeenCalled()
  })

  it.each(['/default Review this', '/default'])(
    'gives a picked agent the whole prompt, not this chat its command: %s',
    async (prompt) => {
      const targetSelection = { agent: 'claude' }
      const { transport, press } = chat(
        {
          // Codex reads /default as its own mode command. To Claude it is a skill's name.
          dispatchCommand: vi.fn(async (text) => ({
            handled: text === '/default',
            accepted: true,
            error: null
          })),
          optionSnapshot: [
            {
              id: 'interactionMode',
              label: 'Mode',
              category: 'mode',
              kind: { type: 'select', currentValue: 'plan', choices: [] },
              valueSource: 'default',
              transport: 'agent-session',
              settable: true
            }
          ],
          harnessSwitch: {
            activeAgent: 'codex',
            pendingSwitch: { agent: 'claude' },
            selectedAgent: 'claude',
            switching: false,
            switchTo: async () => true,
            targetSelection
          }
        },
        'codex'
      )
      await press(prompt)
      expect(transport.dispatchCommand).not.toHaveBeenCalled()
      expect(transport.send).toHaveBeenCalledExactlyOnceWith(
        prompt,
        [],
        expect.objectContaining({ targetSelection })
      )
    }
  )
})
