import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type * as Environments from '../runtime/pairing/environments'
import { WORKTREE_ACTIVATE_HANDLERS } from './worktree-activate'

vi.mock('../runtime/pairing/environments', async (load) => ({
  ...(await load<typeof Environments>()),
  resolveEnvironment: async () => ({ id: 'env-m4' })
}))

// The clause that tells each host window outcome apart in the printed line.
const OUTCOME_CLAUSE = {
  requested: /^Asked the Orca window on /,
  none: /^No Orca window is open on /,
  unavailable: /^Could not reach the Orca window on /,
  unreported: /^Asked (?!the Orca window)/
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
      expect(line).toContain(computer)
      for (const [outcome, clause] of Object.entries(OUTCOME_CLAUSE)) {
        expect(clause.test(line)).toBe(outcome === branch)
      }
    } finally {
      output.mockRestore()
    }
  }
)

// --here asks only this computer's window, so the line reports that window, never the server's.
it.each([
  ['shown', /^Asked the Orca window on this computer to open scan\.$/],
  ['not shown', /^The Orca window on this computer did not open scan; nothing was opened\.$/],
  ['no Orca here', /^No Orca window is open on this computer; nothing was opened\.$/],
  ['headless Orca here', /^No Orca window is open on this computer; nothing was opened\.$/]
] as const)('--here reports what this computer did (%s)', async (reveal, expected) => {
  const client = new RuntimeClient(process.cwd(), undefined, null, 'M4 Air')
  const call = vi
    .spyOn(RuntimeClient.prototype, 'call')
    .mockImplementation(async (method: string) => {
      if (method === 'terminal.reveal' && reveal === 'no Orca here') {
        throw new RuntimeClientError('runtime_unavailable', 'Orca is not running.')
      }
      if (method === 'terminal.reveal' && reveal === 'headless Orca here') {
        throw new RuntimeClientError('runtime_error', 'renderer_unavailable')
      }
      return {
        id: method,
        ok: true,
        result:
          method === 'terminal.reveal'
            ? { reveal: { navigated: reveal === 'shown' } }
            : { worktreeId: 'scan', hostWindow: 'requested' },
        _meta: { runtimeId: 'host' }
      }
    })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await WORKTREE_ACTIVATE_HANDLERS['worktree activate']({
      client,
      cwd: process.cwd(),
      flags: new Map<string, string | boolean>([
        ['worktree', 'id:repo::/scan'],
        ['here', true]
      ]),
      json: false
    })
    expect(String(output.mock.lastCall?.[0])).toMatch(expected)
    // The server is asked without moving its window; only this computer's desktop is asked to show it.
    const calls = call.mock.calls.map(([method, params], index) => ({
      method,
      params,
      onPairedClient: call.mock.contexts[index] === client
    }))
    expect(calls.find((c) => c.method === 'worktree.activate')).toMatchObject({
      params: { navigation: 'caller' },
      onPairedClient: true
    })
    expect(calls.find((c) => c.method === 'terminal.reveal')).toMatchObject({
      params: { worktreeId: 'scan', executionHostId: 'runtime:env-m4' },
      onPairedClient: false
    })
  } finally {
    call.mockRestore()
    output.mockRestore()
  }
})
