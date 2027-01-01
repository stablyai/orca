import { expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatBotIntroTurn } from './native-chat-quiet-turn-rows'

it('keeps a bot first turn bar when it holds a background command without a tool call', () => {
  const kickoff: NativeChatMessage = {
    id: 'intro',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    orcaNotice: 'bot-created',
    blocks: []
  }
  const command: NativeChatMessage = {
    id: 'cmd',
    role: 'system',
    source: 'transcript',
    timestamp: 2,
    blocks: [
      {
        type: 'background-task',
        taskId: 'cmd-1',
        kind: 'command',
        label: 'pnpm lint',
        state: 'done',
        summary: 'All clear'
      }
    ]
  }
  const input = {
    turnKeys: ['intro', 'intro'],
    turnStatuses: {
      active: null,
      completedByTurn: { intro: { startedAt: 1, thinking: false, workedSeconds: 15 } }
    }
  }
  expect(nativeChatBotIntroTurn(input, [kickoff])).toBe('intro')
  expect(nativeChatBotIntroTurn(input, [kickoff, command])).toBeUndefined()
})
