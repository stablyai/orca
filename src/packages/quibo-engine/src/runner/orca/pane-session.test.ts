import { expect, it } from 'vitest'
import { sessionInPane } from './pane-session'

const tab = (leafId: string, id: string) => ({
  type: 'terminal',
  parentTabId: 'tab',
  leafId,
  terminal: `handle-${leafId}`,
  agentStatus: {
    agentType: 'claude',
    providerSession: { key: 'session_id', id, transcriptPath: `/profile/projects/p/${id}.jsonl` }
  }
})

it('takes the session of the launched pane only, never a neighbour in the same worktree', () => {
  const reply = { tabs: [{ type: 'browser' }, tab('b', 'newer'), tab('a', 'mine')] }
  expect(sessionInPane(reply, { paneKey: 'tab:a', terminalHandle: 'handle-b' })).toEqual({
    agent: 'claude',
    value: 'mine',
    transcriptPath: '/profile/projects/p/mine.jsonl'
  })
  expect(sessionInPane(reply, { paneKey: null, terminalHandle: 'handle-b' })?.value).toBe('newer')
  expect(sessionInPane(reply, { paneKey: 'tab:gone', terminalHandle: 'handle-b' })).toBeNull()
  expect(sessionInPane(reply, { paneKey: null, terminalHandle: null })).toBeNull()
})
