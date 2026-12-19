import { expect, it } from 'vitest'
import { createAgentStatusStore } from '../../../shared/agent-status/store/agent-status-store'
import { createAgentChildWorkAdmission } from '../../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { ClaudeChildWorkDecoder } from './claude-child-work-decoder'

it('fills a settled Claude agent’s missing model only from its own spawn result without changing the ending', () => {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/folder', workspaceKind: 'folder' },
    'session-1'
  )
  const store = createAgentStatusStore({ epoch: 'agent-model', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  const admission = createAgentChildWorkAdmission(store, { mintChildWorkId: () => 'child-1' })
  const decoder = new ClaudeChildWorkDecoder()
  function send(frame: Record<string, unknown>, at: number) {
    decoder.observe(frame)
    reconcileAgentChildWorkEvidence({
      store,
      admission,
      parent,
      provider: 'claude',
      evidence: decoder.drain(at)
    })
    return store.getChildren(parent)[0]
  }
  const task = { type: 'system', task_id: 'agent-1', tool_use_id: 'spawn' }
  send({ ...task, subtype: 'task_started', task_type: 'local_agent' }, 100)
  const ended = send({ ...task, subtype: 'task_notification', status: 'completed' }, 200)
  expect(ended).toMatchObject({ membership: 'settled', settledAt: 200, outcome: 'succeeded' })
  function result(id: string, resolvedModel = 'claude-haiku-5-5') {
    return {
      type: 'user',
      session_id: 'session-1',
      uuid: 'result',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id }] },
      tool_use_result: {
        agentId: 'agent-1',
        resolvedModel,
        status: 'completed'
      }
    }
  }
  expect(send(result('another-spawn'), 300)).toEqual(ended)
  const updated = send(result('spawn'), 400)
  expect(updated).toEqual({ ...ended, model: 'claude-haiku-5-5', revision: updated.revision })

  const next = { ...task, tool_use_id: 'new-spawn' }
  const restarted = send({ ...next, subtype: 'task_started', task_type: 'local_agent' }, 500)
  expect(restarted.membership).toBe('live')
  expect(restarted.model).toBeUndefined()
  expect(send(result('spawn'), 600)).toEqual(restarted)
  const finished = send({ ...next, subtype: 'task_notification', status: 'completed' }, 700)
  expect(send(result('new-spawn', 'claude-sonnet-5-5'), 800)).toMatchObject({
    ...finished,
    model: 'claude-sonnet-5-5',
    revision: expect.any(Number)
  })
})
