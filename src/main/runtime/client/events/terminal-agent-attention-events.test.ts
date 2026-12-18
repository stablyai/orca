import { describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { terminalAgentAttentionEvent } from './terminal-agent-attention-events'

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
