import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import type { RendererStatusMember } from './renderer-status-replica'
import { WindowStatusReplicaPool } from './window-status-replica-pool'

const member: RendererStatusMember = {
  paneKey: 'tab:leaf',
  leafId: 'leaf',
  rendererPtyId: 'pty',
  worktreeId: 'workspace',
  statusSuppressionTitle: ''
}
const row = (prompt: string): AgentStatusEntry => ({
  paneKey: 'tab:leaf',
  state: 'working',
  prompt,
  stateStartedAt: 10,
  updatedAt: 20,
  stateHistory: []
})

describe('WindowStatusReplicaPool merged lookup', () => {
  it('shows the most recently reported active row when several windows hold the pane', () => {
    const pool = new WindowStatusReplicaPool()
    const seq = new Map<number, number>()
    const report = (windowId: number, prompt: string | null) => {
      const next = (seq.get(windowId) ?? 0) + 1
      seq.set(windowId, next)
      pool.apply(windowId, {
        type: 'snapshot',
        epoch: 'renderer',
        seq: next,
        rows: prompt === null ? [] : [{ ...member, row: row(prompt) }]
      })
    }
    for (const windowId of [1, 2, 3]) {
      pool.reconcileGraph(
        windowId,
        'renderer',
        new Map([['tab:leaf', member]]),
        new Set(['workspace'])
      )
    }
    report(1, 'one')
    report(2, 'two')
    report(3, 'three')
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('three')
    report(1, 'one again')
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('one again')
    report(1, null)
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('three')
    pool.dropWindow(3)
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('two')
    report(2, null)
    expect(pool.get('tab:leaf')?.row).toBeUndefined()
  })
})
