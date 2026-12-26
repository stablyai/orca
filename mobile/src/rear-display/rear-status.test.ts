import { expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { rearStatus } from './rear-status'
import { encodeRearReading, readRearReading, rearReading } from './rear-cache'

function entry(status: AgentListStatus, childOf?: string): HomeAgentEntry {
  return {
    worktreeId: 'internal',
    workspaceName: 'private workspace',
    repo: 'private',
    branch: 'private',
    agent: {
      state: 'working',
      agentType: 'codex',
      paneKey: status,
      parentPaneKey: childOf ?? null,
      prompt: 'private question',
      taskTitle: 'private title',
      displayName: null,
      lastAssistantMessage: 'private result',
      toolName: 'apply_patch',
      toolInput: 'private code',
      interrupted: false,
      stateStartedAt: 100,
      updatedAt: 100,
      activity: {
        listed: true,
        status,
        childOf,
        unread: true,
        clearable: false,
        sortAt: 100,
        title: 'private task'
      }
    }
  }
}

it('exposes only live, public status codes and counts proven completions, including nested workers', () => {
  const info = {
    hostId: 'local',
    totalWorktrees: 1,
    activeCount: 1,
    countsProvenAt: 94,
    agents: [entry('working'), entry('waiting', 'working'), entry('done'), entry('unconfirmed')]
  }
  const result = rearStatus({
    hosts: [{ id: 'local' }, { id: 'remote' }],
    hostStates: { local: 'connected', remote: 'disconnected' },
    worktreeInfo: { local: info, remote: { ...info, hostId: 'remote' } },
    now: 100
  })
  expect(result).toEqual({
    live: 1,
    total: 2,
    counts: [
      {
        hostId: 'local',
        at: 94,
        summary: { kind: 'tasks', total: 4, running: 1, waiting: 1, done: 1 }
      }
    ],
    running: 1,
    waiting: 1,
    done: 1,
    rows: [
      { name: 'Codex', state: 'waiting', activity: null },
      { name: 'Codex', state: 'unconfirmed', activity: null },
      { name: 'Codex', state: 'working', activity: 'edit' },
      { name: 'Codex', state: 'done', activity: null }
    ]
  })
  const { at, summary } = result.counts[0]
  const withPrivateFields = { ...summary, agents: info.agents }
  const record = rearReading('paired', at ?? 0, withPrivateFields)
  expect(JSON.stringify(record)).not.toContain('private')
  const raw = encodeRearReading(record)
  expect(readRearReading(raw, 'paired', 'tasks', 100)?.data).toEqual({
    kind: 'tasks',
    total: 4,
    running: 1,
    waiting: 1,
    done: 1
  })
  expect(readRearReading(raw, 'paired', 'tasks', 900094)).toBeNull()
})
