import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { codexDispatchChildren } from './native-chat-codex-dispatch-children'
import { nativeChatSubagentHandoff } from '../../subagents/native-chat-subagent-handoff'
import {
  codexWorkerChildPath,
  codexWorkerSubagentTranscript
} from './native-chat-codex-worker-subagents'
import {
  codexWorkerDispatchJournal,
  codexWorkerTranscriptRows
} from './native-chat-codex-worker-journal'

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

it('scopes a reused Codex session to the selected dispatch, including its Stop turn', () => {
  const journal: AgentJournalRenderItem[] = []
  function append(itemId: string, body: AgentJournalItemBody, turnItemId?: string): void {
    const sequence = journal.length + 1
    journal.push({
      itemId,
      revision: 1,
      observedAt: sequence,
      sequence,
      body,
      ...(turnItemId ? { turnScope: { kind: 'turn', turnItemId } } : {})
    })
  }
  append('first-prompt', task('first', 'Say hello'))
  append('first-turn', {
    kind: 'turn',
    turnId: 'provider-first',
    userItemId: 'first-prompt',
    state: 'completed'
  })
  append(
    'first-answer',
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Hello' }]
    },
    'first-turn'
  )
  append('second-prompt', task('second', 'Check the registry'))
  append('second-turn', {
    kind: 'turn',
    turnId: 'provider-second',
    userItemId: 'second-prompt',
    state: 'running'
  })
  append(
    'second-command',
    {
      kind: 'tool-call',
      name: 'Bash',
      state: 'running',
      input: { command: 'rg registry' }
    },
    'second-turn'
  )

  const first = codexWorkerDispatchJournal(journal, 'first')
  expect([first.prompt, first.turnId, first.rows.map((row) => row.id)]).toEqual([
    'Say hello',
    'provider-first',
    ['first-answer']
  ])
  const second = codexWorkerDispatchJournal(journal, 'second')
  expect([second.prompt, second.turnId, second.rows.map((row) => row.id)]).toEqual([
    'Check the registry',
    'provider-second',
    ['second-command']
  ])
  const unknown = codexWorkerDispatchJournal(journal, 'unknown')
  expect(unknown.turnId).toBeUndefined()
  expect(unknown.rows).toEqual([])
})

it('assigns Codex child rosters and activity to their spawner inside the selected dispatch', () => {
  const journal: AgentJournalRenderItem[] = []
  const add = (
    itemId: string,
    body: AgentJournalItemBody,
    turnItemId?: string,
    agentId?: string
  ): void => {
    journal.push({
      itemId,
      body,
      revision: 1,
      sequence: journal.length + 1,
      observedAt: journal.length + 1,
      ...(agentId ? { agentId } : {}),
      ...(turnItemId ? { turnScope: { kind: 'turn', turnItemId } } : {})
    })
  }
  const roster = (id: string, parentId?: string): AgentJournalItemBody => ({
    kind: 'message',
    role: 'system',
    blocks: [
      { type: 'text', text: `Kicked off subagent ${id}` },
      {
        type: 'subagent',
        id,
        parentId,
        label: id,
        state: 'working',
        groupId: 'roster'
      }
    ]
  })
  add('first-prompt', task('first', 'Earlier dispatch'))
  add('first-turn', {
    kind: 'turn',
    turnId: 'first',
    userItemId: 'first-prompt',
    state: 'completed'
  })
  add('old-roster', roster('earlier-agent'), 'first-turn')
  add('second-prompt', task('second', 'Current dispatch'))
  add('second-turn', {
    kind: 'turn',
    turnId: 'second',
    userItemId: 'second-prompt',
    state: 'running'
  })
  add('root-roster', roster('writer'), 'second-turn')
  add('child-roster', roster('editor', 'writer'), 'second-turn')
  add(
    'editor-spawn',
    {
      kind: 'tool-call',
      name: 'spawn_agent',
      state: 'completed',
      input: { agents: ['editor'], prompt: 'Edit the story' }
    },
    'second-turn',
    'writer'
  )
  add(
    'editor-command',
    { kind: 'tool-call', name: 'shell', input: null, state: 'running' },
    'second-turn',
    'editor'
  )

  const { turnItems } = codexWorkerDispatchJournal(journal, 'second')
  const { conversation, subagentRows, entries, parents } = codexWorkerSubagentTranscript(
    turnItems,
    'second'
  )
  expect([...entries.keys()]).toEqual(['writer', 'editor'])
  expect(conversation.flatMap((row) => row.blocks)).toEqual([
    expect.objectContaining({
      type: 'subagent-group',
      agents: [expect.objectContaining({ id: 'writer' })]
    })
  ])
  expect(subagentRows.get('writer')?.[0]?.message.blocks).toEqual([
    expect.objectContaining({
      type: 'subagent-group',
      agents: [expect.objectContaining({ id: 'editor' })]
    })
  ])
  expect(subagentRows.get('editor')?.[0]?.message.blocks).toEqual([
    expect.objectContaining({ type: 'tool-call', name: 'shell' })
  ])
  expect(codexWorkerChildPath('editor', 'second', parents)).toEqual(['writer', 'editor'])
  expect(
    nativeChatSubagentHandoff({
      agentId: 'editor',
      journalItems: turnItems,
      conversation,
      subagentRows
    }).prompt
  ).toBe('Edit the story')
})

it('renders an Orca-launched child from the thread-scoped receipt of the selected task', () => {
  const sessionId = createOrcaSessionId(() => 'a73829ba-3319-41af-bd40-e9374308d6f9')
  const turn = (dispatchId: string): AgentJournalItemBody => ({
    kind: 'turn',
    turnId: dispatchId,
    state: 'completed',
    userItemId: `task-${dispatchId}`
  })
  const start = (dispatchId: string): AgentJournalItemBody => ({
    kind: 'agent-start',
    dispatchId,
    worker: {
      agent: 'codex',
      name: 'Story helper',
      party: { address: `dispatch:${dispatchId}`, orcaSessionId: sessionId, terminalHandle: null }
    },
    task: 'Write a short story.'
  })
  const records: [string, AgentJournalItemBody][] = [
    ['task-first', task('first', 'Earlier dispatch')],
    ['turn-first', turn('first')],
    ['start-first-child', start('first-child')],
    ['task-second', task('second', 'Selected dispatch')],
    ['turn-second', turn('second')],
    ['start-second-child', start('second-child')],
    ['task-third', task('third', 'Later dispatch')],
    ['turn-third', turn('third')],
    ['start-third-child', start('third-child')]
  ]
  const items: AgentJournalRenderItem[] = records.map(([itemId, body], sequence) => ({
    itemId,
    body,
    sequence,
    observedAt: sequence,
    revision: 1,
    turnScope: { kind: 'thread' }
  }))
  const parent = {
    worker: {
      dispatchId: 'second',
      title: 'Parent worker',
      host: 'local',
      chatSessionId: sessionId,
      startedAt: 3,
      settledAt: 6,
      state: 'completed'
    },
    prompt: '',
    target: { kind: 'environment', environmentId: 'worker-host' }
  } as const
  const { turnItems } = codexWorkerDispatchJournal(items, 'second')
  const { conversation } = codexWorkerSubagentTranscript(turnItems, 'second')
  expect(codexWorkerTranscriptRows(conversation).map((row) => row.id)).toEqual([
    'start-second-child'
  ])
  expect([...codexDispatchChildren(turnItems, parent)]).toEqual([
    [
      'start-second-child',
      expect.objectContaining({
        parent,
        target: parent.target,
        prompt: 'Write a short story.',
        worker: expect.objectContaining({ dispatchId: 'second-child', chatSessionId: sessionId })
      })
    ]
  ])
})
