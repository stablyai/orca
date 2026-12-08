import { expect, it, vi } from 'vitest'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover } from './automatic-pane-move'

function makePane(
  ptyId: string,
  paneKey: string,
  sessionId: string | null,
  extra?: Partial<AutomaticSwitchTerminalPane>
): AutomaticSwitchTerminalPane {
  return {
    agent: 'claude',
    pty: { ptyId } as RuntimePtyWorktreeRecord,
    paneKey,
    session: sessionId ? { key: 'session_id', id: sessionId } : null,
    ...extra
  }
}

it('moves idle panes off the spent account, skips busy/unknown/shared/cannotFollow, and re-checks idle in beforeStop', async () => {
  let hostAccount: string | null = 'acct-b'
  const phases = new Map<string, AgentPhase>([
    ['t1:l1', 'rest'],
    ['t2:l2', 'done'],
    ['t3:l3', 'working'],
    ['t4:l4', 'needs-you'],
    ['t5:l5', 'rest'],
    ['t6:l6', 'rest'],
    ['t7:l7', 'rest'],
    ['t8:l8', 'rest'],
    ['t9:l9', 'rest']
  ])
  const accounts = new Map<string, string | null | undefined>([
    ['p1', 'acct-a'],
    ['p2', 'acct-a'],
    ['p3', 'acct-a'],
    ['p4', 'acct-a'],
    ['p5', undefined],
    ['p6', 'acct-a'],
    ['p7', 'acct-a'],
    ['p8', 'acct-a'],
    ['p9', 'acct-a']
  ])
  const panes = [
    makePane('p1', 't1:l1', 's1'),
    makePane('p2', 't2:l2', 's2'),
    makePane('p3', 't3:l3', 's3'),
    makePane('p4', 't4:l4', 's4'),
    makePane('p5', 't5:l5', 's5'),
    makePane('p6', 't6:l6', 'shared'),
    makePane('p7', 't7:l7', 'shared'),
    makePane('p8', 't8:l8', 's8', { cannotFollow: true }),
    makePane('p9', 't9:l9', 's9')
  ]
  const restarted: string[] = []
  const noted = new Map<string, string | null | undefined>()
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => panes,
    paneAccount: (pane) => accounts.get(pane.pty.ptyId),
    noteRestarted: (ptyId, acct) => {
      noted.set(ptyId, acct)
      accounts.set(ptyId, acct)
    }
  }
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: (key) => phases.get(key) ?? 'rest',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      // Simulate p9 starting a turn between plan/stillCurrent and sync beforeStop.
      if (ptyId === 'p9') {
        phases.set('t9:l9', 'working')
      }
      if (!(await stillCurrent()) || !beforeStop({ ptyId } as RuntimePtyWorktreeRecord)) {
        return { ok: false, reason: 'busy' }
      }
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  expect(restarted).toEqual(['p1', 'p2'])
  expect(noted.get('p1-next')).toBe('acct-b')
  expect(noted.get('p2-next')).toBe('acct-b')

  // Second switch B -> C moves the panes restarted in the first switch.
  hostAccount = 'acct-c'
  panes.splice(0, 2, makePane('p1-next', 't1:l1', 's1'), makePane('p2-next', 't2:l2', 's2'))
  const beforeSecond = restarted.length
  await mover.moveAfterSwitch('claude', adapter, 'acct-b')
  expect(restarted.slice(beforeSecond)).toEqual(['p1-next', 'p2-next'])
  expect(noted.get('p1-next-next')).toBe('acct-c')
  expect(noted.get('p2-next-next')).toBe('acct-c')
})

it('does nothing when resumes is false or automatic switching is disabled', async () => {
  const restart = vi.fn()
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => false,
    phaseOf: () => 'rest',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: restart
  })
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => [makePane('p1', 't1:l1', 's1')],
    paneAccount: () => 'acct-a'
  }
  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  expect(restart).not.toHaveBeenCalled()
})
