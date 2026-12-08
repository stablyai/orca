import { expect, it } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { AgentStatusSubscriptions } from './agent-status-subscriptions'
import { forwardCliAgentStatus } from './cli-agent-status-projection'

it('forwards only live owner terminal status metadata, not internal hook fields', async () => {
  const agentStatusEvents = new AgentStatusSubscriptions()
  const subscriber = agentStatusEvents.start('local-cli', {})
  const runtime = {
    agentStatusEvents,
    getTerminalHandleForPaneKey: (paneKey: string) =>
      paneKey === 'fixture-pane' ? 'term_owner' : null
  }
  const row: EnrichedAgentHookEventPayload = {
    paneKey: 'fixture-pane',
    worktreeId: 'repo::/workspace',
    connectionId: null,
    receivedAt: 20,
    stateStartedAt: 20,
    launchToken: 'fixture-private-field',
    payload: { state: 'waiting', prompt: 'fixture prompt must not be forwarded' }
  }
  try {
    forwardCliAgentStatus(runtime, { ...row, worktreeId: undefined })
    forwardCliAgentStatus(runtime, { ...row, paneKey: 'no-bound-terminal' })
    forwardCliAgentStatus(runtime, { ...row, restoredUnconfirmed: true })
    forwardCliAgentStatus(runtime, { ...row, programStatusOnly: true })
    forwardCliAgentStatus(runtime, {
      ...row,
      worktreeId: personWorkspaceKey({
        folderWorkspaceId: 'folder-a',
        botId: 'bot',
        accountId: 'person-b'
      })
    })
    forwardCliAgentStatus(runtime, row)
    expect(await agentStatusEvents.read('local-cli', subscriber)).toEqual({
      kind: 'events',
      events: [
        {
          type: 'agent.status.changed',
          payload: {
            workspaceId: 'repo::/workspace',
            terminalId: 'term_owner',
            state: 'waiting',
            receivedAt: 20
          }
        }
      ]
    })
  } finally {
    agentStatusEvents.clear()
  }
})
