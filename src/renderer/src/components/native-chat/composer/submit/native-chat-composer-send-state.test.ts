import { describe, expect, it } from 'vitest'
import { nativeChatComposerSendState } from './native-chat-composer-send-state'

function baseInput() {
  return {
    agent: 'codex' as const,
    draft: '',
    messageDelivery: true,
    imageAttachments: [],
    pastedTextSaving: false,
    preparingDrop: false,
    pendingConversationReference: false,
    disabled: false,
    structuredTransport: undefined,
    editSession: undefined,
    isWorking: false,
    canStop: false
  }
}

describe('nativeChatComposerSendState pending conversation reference and stop gating', () => {
  it('disables Send and Save while a conversation reference is pending', () => {
    const sendState = nativeChatComposerSendState({
      ...baseInput(),
      draft: 'Check this chat',
      pendingConversationReference: true
    })
    expect(sendState.sendHeld).toBe(true)
    expect(sendState.sendButtonDisabled).toBe(true)

    const editState = nativeChatComposerSendState({
      ...baseInput(),
      draft: 'Edited message',
      editSession: { canSave: true },
      pendingConversationReference: true
    })
    expect(editState.sendHeld).toBe(true)
    expect(editState.sendButtonDisabled).toBe(true)
  })

  it('keeps Stop enabled while a conversation reference is pending when stopping is available, and disabled when unavailable', () => {
    const stopAvailable = nativeChatComposerSendState({
      ...baseInput(),
      isWorking: true,
      canStop: true,
      pendingConversationReference: true
    })
    expect(stopAvailable.sendHeld).toBe(true)
    expect(stopAvailable.sendButtonDisabled).toBe(false)

    const stopUnavailable = nativeChatComposerSendState({
      ...baseInput(),
      isWorking: true,
      canStop: false,
      pendingConversationReference: false
    })
    expect(stopUnavailable.sendButtonDisabled).toBe(true)

    const stopUnavailableWhilePending = nativeChatComposerSendState({
      ...baseInput(),
      isWorking: true,
      canStop: false,
      pendingConversationReference: true
    })
    expect(stopUnavailableWhilePending.sendButtonDisabled).toBe(true)
  })
})
