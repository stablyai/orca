import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_ACTIVATE_HANDLERS } from './worktree-activate'

// The clause that tells each host window outcome apart in the printed line.
const OUTCOME_CLAUSE = {
  requested: 'Orca does not confirm it switched',
  none: 'no Orca window is open on',
  unavailable: 'could not submit the request',
  unreported: 'does not report whether the request was submitted'
} as const

// [pairing code, environment name, host window outcome, computer named, outcome branch]
it.each([
  [null, null, 'requested', 'this computer', 'requested'],
  [null, 'M4 Air', 'requested', 'M4 Air', 'requested'],
  ['pairing-code', null, 'requested', 'the paired computer', 'requested'],
  // An empty ORCA_ENVIRONMENT beside a pairing code reaches the client as '' (src/cli/index.ts
  // treats it as unset, so RuntimeClient's own default reads it) and names no computer.
  ['pairing-code', '', 'requested', 'the paired computer', 'requested'],
  ['pairing-code', '', 'none', 'the paired computer', 'none'],
  [null, 'M4 Air', 'none', 'M4 Air', 'none'],
  [null, null, 'unavailable', 'this computer', 'unavailable'],
  [null, null, undefined, 'this computer', 'unreported']
] as const)(
  'reports the window outcome for %s/%s (%s) on %s',
  async (pairingCode, environment, hostWindow, computer, branch) => {
    const client = new RuntimeClient(process.cwd(), undefined, pairingCode, environment)
    vi.spyOn(client, 'call').mockResolvedValue({
      id: 'activate',
      ok: true,
      result: { worktreeId: 'scan', ...(hostWindow ? { hostWindow } : {}) },
      _meta: { runtimeId: 'host' }
    })
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await WORKTREE_ACTIVATE_HANDLERS['worktree activate']({
        client,
        cwd: process.cwd(),
        flags: new Map([['worktree', 'id:repo::/scan']]),
        json: false
      })
      const line = String(output.mock.lastCall?.[0])
      expect(line).toContain(`on ${computer}`)
      for (const [outcome, clause] of Object.entries(OUTCOME_CLAUSE)) {
        expect(line.includes(clause)).toBe(outcome === branch)
      }
    } finally {
      output.mockRestore()
    }
  }
)
