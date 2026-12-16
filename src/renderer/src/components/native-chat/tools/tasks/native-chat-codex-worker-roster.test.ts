import { foldStructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexWorkerSubagentTranscript } from './native-chat-codex-worker-subagents'
import { codexWorkerDispatchJournal } from './native-chat-codex-worker-journal'

function task(dispatchId: string, prompt: string): AgentJournalItemBody {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', dispatchId, runId: 'run', taskId: dispatchId }
    }
  }
}

it('shows a resumed child in its new dispatch without replacing the previous result', () => {
  const rootTurn = (id: string): AgentJournalItemBody => ({
    kind: 'turn',
    turnId: id,
    userItemId: `prompt-${id}`,
    state: 'completed'
  })
  const reply = (text: string): AgentJournalItemBody => ({
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }]
  })
  const items: AgentJournalRenderItem[] = []
  const add = (
    itemId: string,
    body: AgentJournalItemBody,
    extra?: Partial<AgentJournalRenderItem>
  ) => {
    const sequence = items.length + 1
    items.push({ itemId, body, sequence, observedAt: sequence, revision: 1, ...extra })
  }
  const scope = (id: string) => ({ kind: 'turn' as const, turnItemId: `turn-${id}` })
  add('prompt-first', task('first', 'First dispatch'))
  add('turn-first', rootTurn('first'))
  add(
    'roster',
    {
      kind: 'message',
      role: 'system',
      blocks: [
        {
          type: 'subagent',
          id: 'child',
          groupId: 'turn-first',
          label: 'Story helper',
          startedAt: 6,
          state: 'completed',
          lastMessage: 'Second result',
          run: 'child-run-2'
        }
      ]
    },
    { revision: 3, turnScope: scope('first') }
  )
  add('codex:child:child-run-1:0', reply('First result'), {
    agentId: 'child',
    turnScope: scope('first')
  })
  add('prompt-second', task('second', 'Second dispatch'))
  add('turn-second', rootTurn('second'))
  add('codex:child:child-run-2:0', reply('Second result'), {
    agentId: 'child',
    attempt: 2,
    turnScope: scope('second')
  })
  add('prompt-third', task('third', 'Unrelated work'))
  add('turn-third', rootTurn('third'))
  const read = (id: string) =>
    codexWorkerSubagentTranscript(codexWorkerDispatchJournal(items, id).turnItems, id).entries.get(
      'child'
    )
  expect(read('first')).toMatchObject({ label: 'Story helper', lastMessage: 'First result' })
  expect(read('second')).toMatchObject({
    label: 'Story helper',
    lastMessage: 'Second result',
    state: 'completed'
  })
  expect(read('third')).toBeUndefined()
  expect(
    codexWorkerDispatchJournal(
      items.filter(({ itemId }) => itemId !== 'roster'),
      'second'
    ).missingRoster
  ).toBe(true)
  items.splice(6, 1) // A resumed run's roster can arrive before its first transcript row.
  expect(read('second')?.label).toBe('Story helper')
  const retained = foldStructuredAgentSubagentRoster(new Map(), items)
  const beforeOutput = items.slice(4)
  expect(codexWorkerDispatchJournal(beforeOutput, 'second', [], retained).missingRoster).toBe(true)
  expect(codexWorkerDispatchJournal(beforeOutput, 'third', [], retained).missingRoster).toBe(false)
  const resume: AgentJournalRenderItem = {
    itemId: 'resume',
    sequence: 7,
    observedAt: 7,
    revision: 1,
    turnScope: scope('second'),
    body: {
      kind: 'tool-call',
      name: 'followup_task',
      state: 'completed',
      input: { agents: ['child'] }
    }
  }
  items.splice(6, 0, resume)
  const tail = items.slice(4)
  expect(codexWorkerDispatchJournal(tail, 'second').missingRoster).toBe(true)
  expect(codexWorkerDispatchJournal(tail, 'third').missingRoster).toBe(false)
  expect(codexWorkerDispatchJournal(items, 'second').missingRoster).toBe(false)
  expect(read('second')?.label).toBe('Story helper')
  expect(read('third')).toBeUndefined()
})
