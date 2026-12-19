import { expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { openAgentPane } from './agent-conversation-list'

const id = testOrcaSessionId('550e8400-e29b-41d4-a716-446655440000')
const pane = {
  terminalHandle: 'term-a',
  worktreeId: 'folder:demo',
  paneKey: 'tab:00000000-0000-4000-8000-000000000001'
}
const terminal = { kind: 'terminal', orcaSessionId: id } as const
const hooks = vi.hoisted(() => ({
  terminalAgentPlaces: vi.fn(),
  getPublicStatusSnapshotForPane: vi.fn()
}))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({ agentHookServer: hooks }))

it('never substitutes another host or a closed chat for an open local tab', async () => {
  const locate = (executionHostId: 'local' | 'runtime:other', visible: boolean) => {
    const record = agentSessionConversationView(
      agentSessionRecordFixture({ sessionId: id, location: { executionHostId } })
    )
    return openAgentPane({
      kind: 'chat',
      orcaSessionId: id,
      record,
      store: {
        getRecord: () => record,
        listRecords: () => [record],
        listVisibleSessionIds: () => (visible ? [id] : [])
      }
    })
  }
  expect(await locate('local', true)).toMatchObject({ worktreeId: 'workspace-1' })
  expect(await locate('runtime:other', true)).toBeNull()
  expect(await locate('local', false)).toBeNull()
})

it('requires one live terminal and matching current identity on this computer', async () => {
  hooks.terminalAgentPlaces.mockImplementation((_id, options) =>
    options?.includeSleeping ? [pane] : []
  )
  hooks.getPublicStatusSnapshotForPane.mockReturnValue([
    { ...pane, orcaSessionId: id, connectionId: null }
  ])
  expect(await openAgentPane(terminal)).toBeNull()
  hooks.terminalAgentPlaces.mockResolvedValue([pane, { ...pane, worktreeId: 'folder:other' }])
  expect(await openAgentPane(terminal)).toBeNull()
  hooks.terminalAgentPlaces.mockResolvedValue([pane])
  expect(await openAgentPane(terminal)).toEqual(pane)
  hooks.getPublicStatusSnapshotForPane.mockReturnValue([
    { ...pane, orcaSessionId: 'replacement', connectionId: null }
  ])
  expect(await openAgentPane(terminal)).toBeNull()
})
