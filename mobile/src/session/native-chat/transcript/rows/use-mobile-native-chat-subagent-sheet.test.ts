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

it('reads a nested subagent run from the rows of the subagent that spawned it', () => {
  const rows = new Map<string, NativeChatMessage[]>([
    [
      'child',
      [
        {
          id: 'child-turn',
          role: 'assistant',
          source: 'transcript',
          timestamp: 2,
          agentId: 'child',
          blocks: [
            {
              type: 'tool-call',
              callId: 'grandchild-call',
              name: 'Agent',
              input: { prompt: 'Check the nested assignment.' },
              state: 'completed'
            },
            {
              type: 'subagent',
              id: 'grandchild',
              label: 'Nested',
              state: 'completed',
              groupId: 'group',
              run: 'grandchild-call'
            }
          ]
        }
      ]
    ]
  ])
  expect(mobileNativeChatSubagentPrompt('grandchild', [], rows)).toBe(
    'Check the nested assignment.'
  )
})

it('shows a resumed subagent its launch prompt, not the follow-up its resume call carries', () => {
  const conversation: NativeChatMessage[] = [
    {
      id: 'parent-turn',
      role: 'assistant',
      source: 'transcript',
      timestamp: 1,
      blocks: [
        {
          type: 'tool-call',
          callId: 'launch',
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
          run: 'resume'
        },
        {
          type: 'tool-call',
          callId: 'resume',
          name: 'SendMessage',
          input: { to: 'child', message: 'A follow-up' },
          state: 'completed'
        }
      ]
    }
  ]
  const rows = new Map<string, NativeChatMessage[]>([
    [
      'child',
      [
        {
          id: 'first-run',
          role: 'assistant',
          source: 'transcript',
          timestamp: 2,
          agentId: 'child',
          producerKind: 'agent',
          providerParentRef: 'launch',
          blocks: [{ type: 'text', text: 'first-run' }]
        },
        {
          id: 'second-run',
          role: 'assistant',
          source: 'transcript',
          timestamp: 3,
          agentId: 'child',
          producerKind: 'agent',
          providerParentRef: 'resume',
          attempt: 2,
          blocks: [{ type: 'text', text: 'second-run' }]
        }
      ]
    ]
  ])
  expect(mobileNativeChatSubagentPrompt('child', conversation, rows)).toBe(
    'Review the initial assignment.'
  )
})
