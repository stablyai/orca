import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

async function runRmAgainstKeptHost(kept: RuntimeWorktreeRemoveResult, json: boolean) {
<<<<<<< HEAD
  // Run outside any Topo terminal or chat so the caller lookup makes no requests.
  vi.stubEnv('TOPO_TERMINAL_HANDLE', '')
  vi.stubEnv('TOPO_PANE_KEY', '')
  vi.stubEnv('TOPO_AGENT_SESSION_ID', '')
=======
  // Run outside any Orca terminal or chat so the caller lookup makes no requests.
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_PANE', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
    const result =
      method === 'worktree.show'
        ? { worktree: { id: 'repo-1::/work/probe', path: '/work/probe', hostId: 'local' } }
        : method === 'worktree.rm'
          ? kept
          : undefined
    if (!result) {
      throw new Error(`unexpected ${method}`)
    }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const args = ['worktree', 'rm', '--worktree', 'id:wt-1', ...(json ? ['--json'] : [])]
  await runCliMain(args, process.cwd())
  return String(log.mock.calls[0]?.[0])
}

it('exits 1 from worktree rm when the host keeps the workspace for a checkout at its path', async () => {
  const kept: RuntimeWorktreeRemoveResult = { removed: false, replacementCheckoutAtPath: true }

  const output = await runRmAgainstKeptHost(kept, true)

  expect(process.exitCode).toBe(1)
  expect(JSON.parse(output).result).toEqual(kept)
})

it('says why worktree rm kept the workspace when Git could not be checked', async () => {
  const output = await runRmAgainstKeptHost(
    { removed: false, replacementCheckoutAtPath: true, replacementCheckoutUnconfirmed: true },
    false
  )

  expect(process.exitCode).toBe(1)
  expect(output).toBe("removed: false\nCouldn't check with Git, so Topo kept the workspace.")
})
