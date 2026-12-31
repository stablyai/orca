import { expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatBotIntroTurn } from './native-chat-quiet-turn-rows'

it('keeps a bot introduction expandable when a background report has no tool call', () => {
  const kickoff: NativeChatMessage = {
    id: 'intro',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    orcaNotice: 'bot-created',
    blocks: []
  }
  const report: NativeChatMessage = {
    id: 'report',
    role: 'system',
    source: 'transcript',
    timestamp: 2,
    blocks: [
      {
        type: 'background-task',
        taskId: 'wait',
        kind: 'command',
        label: 'orca orchestration check --wait',
        state: 'done',
        summary: 'Worker finished'
      }
    ]
  }
  const input = {
    turnKeys: ['intro', 'intro'],
    turnStatuses: {
      active: null,
      completedByTurn: { intro: { startedAt: 1, thinking: false, workedSeconds: 30 } }
    }
  }
  expect(nativeChatBotIntroTurn(input, [kickoff])).toBe('intro')
  expect(nativeChatBotIntroTurn(input, [kickoff, report])).toBeUndefined()
})
