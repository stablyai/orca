import { expect, it } from 'vitest'
import { retainHookRootContext } from '#shared/agent-hook-listener/pane-provider-session'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AgentHookServer } from '../agent-hook-server'
import { PANE } from './server.test-fixtures'

it('a child without a session keeps the root launch with the root ID', () => {
  const root: AgentHookEventPayload = {
    paneKey: PANE,
    connectionId: null,
    payload: { agentType: 'copilot', state: 'working', prompt: 'p' },
    providerSession: { key: 'session_id', id: 'old' },
    launchToken: 'A'
  }
  const child = { ...root, providerSession: undefined, toolAgentId: 'tool', launchToken: 'B' }
  const retained = retainHookRootContext(child, root, true, true, undefined)
  expect(retained.providerSession).toEqual(root.providerSession)
  expect(retained.launchToken).toBe('A')
})

it('a remote Pi model change cannot relabel the current conversation with a different launch', () => {
  const server = new AgentHookServer()
  const post = {
    paneKey: PANE,
    worktreeId: 'wt',
    source: 'pi',
    payload: { agentType: 'pi', state: 'working', prompt: 'p' }
  }
  try {
    server.ingestRemote(
      {
        ...post,
        launchToken: 'A',
        providerSession: { key: 'session_id', id: 'old', transcriptPath: '/logs/a.jsonl' }
      },
      'ssh'
    )
    server.ingestRemote(
      {
        ...post,
        launchToken: 'B',
        hookEventName: 'model_select',
        restatesClientRow: true,
        payload: { ...post.payload, model: 'sonnet' }
      },
      'ssh'
    )
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      model: 'sonnet',
      providerSession: { id: 'old' },
      launchToken: 'A'
    })
  } finally {
    server.stop()
  }
})
