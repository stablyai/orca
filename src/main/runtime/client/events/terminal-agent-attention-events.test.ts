import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { StatusRowMutationListener } from '../../../agent-hooks/server/server-types'
import {
  AgentTransitionDetector,
  type AgentPaneChange
} from '../../../agent-hooks/observations/agent-transition-detector'
import {
  publishTerminalAgentAttention,
  terminalAgentAttentionEvent
} from './terminal-agent-attention-events'

const workspace = { worktreeId: 'repo::/work/wt', sshHostId: null }

function moved(
  from: 'needs-you' | 'done' | 'working' | 'rest',
  to: 'needs-you' | 'done' | 'working' | 'rest'
): AgentPaneChange {
  return { kind: 'moved', paneKey: 'tab-1:1', workspace, from, to, at: 1, transition: null }
}

describe('terminalAgentAttentionEvent', () => {
  it('announces a finish and a need for input', () => {
    expect(terminalAgentAttentionEvent(moved('working', 'done'))).toEqual({
      type: 'terminalAgentAttention',
      worktreeId: 'repo::/work/wt'
    })
    expect(terminalAgentAttentionEvent(moved('working', 'needs-you'))).toEqual({
      type: 'terminalAgentAttention',
      worktreeId: 'repo::/work/wt'
    })
  })

  it('stays quiet for work starting, a stopped turn, seeds and plain observations', () => {
    expect(terminalAgentAttentionEvent(moved('done', 'working'))).toBeNull()
    expect(terminalAgentAttentionEvent(moved('working', 'rest'))).toBeNull()
    expect(terminalAgentAttentionEvent(moved('done', 'done'))).toBeNull()
    expect(
      terminalAgentAttentionEvent({
        kind: 'seeded',
        paneKey: 'tab-1:1',
        workspace,
        phase: 'done',
        at: 1
      })
    ).toBeNull()
    expect(
      terminalAgentAttentionEvent({
        kind: 'observed',
        paneKey: 'tab-1:1',
        workspace,
        phase: 'done',
        at: 1
      })
    ).toBeNull()
  })
})

it('announces a new question or later finish within a phase once, without replaying restatements', () => {
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => workspace.worktreeId,
    subscribeToPtyExit: () => () => {},
    now: () => 100
  })
  let row: AgentStatusIpcPayload = {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    worktreeId: workspace.worktreeId,
    connectionId: null,
    state: 'waiting',
    prompt: 'build',
    agentType: 'claude',
    stateStartedAt: 1,
    receivedAt: 1
  }
  const notices: number[] = []
  const stop = publishTerminalAgentAttention(detector, () => notices.push(row.receivedAt))
  let changed: StatusRowMutationListener
  const detach = detector.attach({
    getStatusSnapshot: () => [row],
    getStatusSnapshotForPane: () => [row],
    subscribeStatusRowMutations: (listener) => {
      changed = listener
      return () => {}
    }
  })
  const update = (patch: Partial<AgentStatusIpcPayload>) => {
    const before = row
    row = { ...row, ...patch, receivedAt: before.receivedAt + 1 }
    changed({ before, after: row })
  }
  update({ state: 'blocked', stateStartedAt: 2 })
  update({})
  update({ state: 'done', stateStartedAt: 4, turnEndedAt: 4 })
  update({ turnEndedAt: 5 })
  update({})
  update({ isReplay: true, turnEndedAt: 7 })
  update({ isReplay: false })
  expect(notices).toEqual([2, 4, 5])
  detach()
  stop()
})
