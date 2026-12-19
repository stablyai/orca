import { describe, expect, it, vi } from 'vitest'
import { HostError, type HostAgent } from '../bridge/host-contract'
import { createOrcaAdapter, type OrcaAdapter } from './orca'
import { parseOrcaAgents } from './orca-reply'
import { createTransitionAdapter } from './transition'

const reply = (result: unknown): string => JSON.stringify({ id: '1', ok: true, result })

const terminal = (handle: string, leafId: string, extra: object) => ({
  handle,
  ptyId: `pty-${leafId}`,
  worktreeId: 'repo::/w',
  worktreePath: '/w',
  tabId: 'tab',
  leafId,
  title: '✳ Claude Code',
  connected: true,
  ...extra
})

const agent = (paneId: string, name: string): HostAgent => ({
  paneId,
  seatId: 's',
  name,
  kind: 'claude',
  cwd: null,
  status: 'working',
  alive: true
})

// Only the overridden calls are reached; the real adapter just supplies the rest of the contract.
const host = (list: () => Promise<HostAgent[]>): OrcaAdapter => ({
  ...createOrcaAdapter({ env: {} }),
  agents: list,
  tell: vi.fn(async () => {})
})

describe('parseOrcaAgents', () => {
  it('lists agent panes with the registered name and reported state, and no plain shells', () => {
    const terminals = reply({
      terminals: [terminal('term_a', 'a', {}), terminal('term_shell', 'b', { title: 'zsh' })]
    })
    const worktrees = reply({
      worktrees: [
        {
          worktreeId: 'repo::/w',
          displayName: 'w',
          liveTerminalCount: 2,
          agents: [{ paneKey: 'tab:a', state: 'waiting', agentType: 'claude' }]
        }
      ]
    })

    expect(parseOrcaAgents(terminals, worktrees, new Map([['pty-a', 'worker-q1']]))).toEqual([
      {
        paneId: 'term_a',
        seatId: 'repo::/w',
        name: 'worker-q1',
        kind: 'claude',
        cwd: '/w',
        status: 'blocked',
        alive: true
      }
    ])
  })
})

describe('createTransitionAdapter', () => {
  it('types into no pane when both hosts use the name', async () => {
    const daemon = host(async () => [agent('term_a', 'worker-q1')])
    const legacy = host(async () => [agent('w1:p1', 'worker-q1')])

    await expect(createTransitionAdapter(daemon, legacy).tell('worker-q1', 'go')).rejects.toThrow(
      'more than one'
    )
    expect(daemon.tell).not.toHaveBeenCalled()
    expect(legacy.tell).not.toHaveBeenCalled()
  })

  it('skips an absent host but not a failing one', async () => {
    const daemon = host(async () => [agent('term_a', 'worker-q1')])
    const gone = host(async () => {
      throw new HostError('unavailable', 'not running')
    })
    const broken = host(async () => {
      throw new HostError('timeout', 'timed out')
    })

    await expect(createTransitionAdapter(daemon, gone).agents()).resolves.toHaveLength(1)
    await expect(createTransitionAdapter(daemon, broken).agents()).rejects.toThrow('timed out')
  })
})
