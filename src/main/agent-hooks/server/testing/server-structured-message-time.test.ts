import { expect, it } from 'vitest'
import { makeStructuredAgentStatusSubject } from '../../../../shared/agent-status/contracts/agent-status-subject'
import { AgentHookServer } from '../agent-hook-server'

it('preserves the message clock through canonical host publication until a different conversation takes over', () => {
  const server = new AgentHookServer()
  const subject = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', workspaceKind: 'folder', workspaceId: '/alpha', wslDistro: null },
    'session-1'
  )
  const times: (number | undefined)[] = []
  server.setListener((event) => times.push(event.latestMessageAt))
  const status = {
    sessionId: subject.sessionId,
    workspaceId: subject.workspaceId,
    agent: 'codex',
    status: 'working',
    latestPrompt: 'Question',
    updatedAt: 300,
    providerSession: { key: 'session_id', id: 'first' }
  } as const
  server.ingestStructuredStatus({ ...status, latestMessageAt: 200 }, subject)
  server.ingestStructuredStatus({ ...status, updatedAt: 400, toolName: 'Read' }, subject)
  server.ingestStructuredStatus(
    { ...status, updatedAt: 500, providerSession: { ...status.providerSession, id: 'second' } },
    subject
  )
  expect(times).toEqual([200, 200, undefined])
})
