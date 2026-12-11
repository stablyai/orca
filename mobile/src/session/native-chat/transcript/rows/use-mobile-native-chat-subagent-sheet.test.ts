import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatSubagentPrompt } from './use-mobile-native-chat-subagent-sheet'

const spawnedWith = (run: string | undefined): NativeChatMessage[] => [
  {
    id: 'parent-turn',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'tool-call',
        callId: 'spawn-call',
        name: 'Agent',
        input: { prompt: 'Review the initial assignment.' },
        state: 'completed'
      },
      {
        type: 'subagent',
        id: 'child',
        label: 'Reviewer',
        state: 'completed',
        groupId: 'group',
        ...(run === undefined ? {} : { run })
      }
    ]
  }
]

it('reads the task from the spawn call that the subagent run names', () => {
  expect(mobileNativeChatSubagentPrompt('child', spawnedWith('spawn-call'), new Map())).toBe(
    'Review the initial assignment.'
  )
})

it('reports no task when the provider names no run for the subagent', () => {
  expect(mobileNativeChatSubagentPrompt('child', spawnedWith(undefined), new Map())).toBeNull()
})
