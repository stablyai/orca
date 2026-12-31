// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  hasBotMentionPeekBack,
  openBotMentionPeek,
  readBotMentionPeekRequest,
  stepBackBotMentionPeek,
  takeBotMentionPeekReturnFocus
} from './bot-mention-peek-modal'

// Pure store and Back-stack state transitions for bot-mention-peek-modal (not Radix DOM focus lifecycle).
describe('bot-mention-peek-modal state transitions', () => {
  beforeEach(() => {
    takeBotMentionPeekReturnFocus()
    appStoreActions.closeModal()
  })

  it('preserves original return focus and Back stack across A -> B -> Back -> final close', () => {
    const triggerA = document.createElement('button')
    const triggerB = document.createElement('button')

    openBotMentionPeek({ botId: 'bot-a', hostId: 'local' }, { returnFocusTo: triggerA })
    expect(useAppStore.getState().activeModal).toBe('bot-mention-peek')
    expect(readBotMentionPeekRequest(useAppStore.getState().modalData)).toEqual({
      botId: 'bot-a',
      hostId: 'local'
    })
    expect(hasBotMentionPeekBack()).toBe(false)

    // Chained peek to B pushes A onto Back stack without replacing triggerA.
    openBotMentionPeek(
      { botId: 'bot-b', hostId: 'runtime:env-build', chatId: 'chat-2' },
      { returnFocusTo: triggerB }
    )
    expect(readBotMentionPeekRequest(useAppStore.getState().modalData)).toEqual({
      botId: 'bot-b',
      hostId: 'runtime:env-build',
      chatId: 'chat-2'
    })
    expect(hasBotMentionPeekBack()).toBe(true)

    // Stepping back returns to A and keeps original triggerA intact until final dismissal.
    stepBackBotMentionPeek()
    expect(readBotMentionPeekRequest(useAppStore.getState().modalData)).toEqual({
      botId: 'bot-a',
      hostId: 'local'
    })
    expect(hasBotMentionPeekBack()).toBe(false)

    // Final close consumes triggerA once.
    expect(takeBotMentionPeekReturnFocus()).toBe(triggerA)
    expect(takeBotMentionPeekReturnFocus()).toBeNull()
  })

  it('returns the original trigger and clears Back stack on direct final close from a chained peek', () => {
    const triggerA = document.createElement('button')

    openBotMentionPeek({ botId: 'bot-a', hostId: 'local' }, { returnFocusTo: triggerA })
    openBotMentionPeek({ botId: 'bot-a', hostId: 'local' })
    expect(hasBotMentionPeekBack()).toBe(false)

    openBotMentionPeek({ botId: 'bot-b', hostId: 'local' })
    expect(hasBotMentionPeekBack()).toBe(true)

    expect(takeBotMentionPeekReturnFocus()).toBe(triggerA)
    expect(hasBotMentionPeekBack()).toBe(false)
  })
})
