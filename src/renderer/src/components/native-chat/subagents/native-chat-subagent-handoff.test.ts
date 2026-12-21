import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { nativeChatSubagentHandoff } from './native-chat-subagent-handoff'

const childRow = (
  itemId: string,
  sequence: number,
  providerParentRef: string,
  attempt?: number
): AgentJournalRenderItem => ({
  itemId,
  sequence,
  revision: 1,
  observedAt: sequence,
  agentId: 'child',
  producerKind: 'agent',
  providerParentRef,
  ...(attempt ? { attempt } : {}),
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] }
})

const resumedHandoff = (resumeCall: { name: string; input: Record<string, unknown> }) =>
  nativeChatSubagentHandoff({
    agentId: 'child',
    journalItems: [
      {
        itemId: 'launch',
        sequence: 1,
        revision: 1,
        observedAt: 1,
        body: {
          kind: 'tool-call',
          name: 'Agent',
          callId: 'launch',
          input: { prompt: 'Review the initial assignment.' },
          state: 'completed'
        }
      },
      {
        itemId: 'roster',
        sequence: 2,
        revision: 4,
        observedAt: 2,
        body: {
          kind: 'message',
          role: 'system',
          blocks: [
            {
              type: 'subagent',
              id: 'child',
              label: 'Reviewer',
              state: 'completed',
              groupId: 'g',
              run: 'resume'
            }
          ]
        }
      },
      childRow('first-run', 3, 'launch'),
      childRow('second-run', 5, 'resume', 2)
    ],
    conversation: [
      {
        id: 'resume-parent',
        role: 'assistant',
        source: 'transcript',
        timestamp: 4,
        blocks: [
          { type: 'tool-call', callId: 'resume', state: 'completed', ...resumeCall },
          { type: 'tool-result', callId: 'resume', output: 'Latest reply' }
        ]
      }
    ],
    subagentRows: new Map()
  })

// #52973: Claude resumes a subagent through `SendMessage`, which names a new run and has no prompt.
it('keeps the first prompt of a subagent resumed by SendMessage, with the latest reply', () => {
  expect(
    resumedHandoff({ name: 'SendMessage', input: { to: 'child', message: 'A follow-up' } })
  ).toEqual({ prompt: 'Review the initial assignment.', reply: 'Latest reply', error: null })
})

it('keeps the first prompt of a subagent resumed by a legacy Agent call with a new prompt', () => {
  expect(
    resumedHandoff({ name: 'Agent', input: { resume: 'child', prompt: 'A follow-up' } })
  ).toEqual({ prompt: 'Review the initial assignment.', reply: 'Latest reply', error: null })
})

// Pi's `subagent` call names the assignment `task`; some models nest every argument under `args`.
it.each([
  { task: 'List files, then read a.txt.', agent: 'delegate', async: true },
  { args: { task: 'List files, then read a.txt.', agent: 'delegate', async: true } }
])('reads the task of a Pi subagent spawn call from its progress row (%#)', (input) => {
  const handoff = nativeChatSubagentHandoff({
    agentId: 'child',
    journalItems: [
      {
        itemId: 'spawn',
        sequence: 1,
        revision: 1,
        observedAt: 1,
        body: {
          kind: 'tool-call',
          name: 'subagent',
          callId: 'call_spawn',
          input,
          state: 'completed'
        }
      },
      {
        itemId: 'progress',
        sequence: 2,
        revision: 3,
        observedAt: 2,
        agentId: 'child',
        producerKind: 'agent',
        providerParentRef: 'call_spawn',
        body: { kind: 'status', text: 'Running bash · 2 turns · 2 tool calls' }
      }
    ],
    conversation: [],
    subagentRows: new Map()
  })
  expect(handoff.prompt).toBe('List files, then read a.txt.')
})
