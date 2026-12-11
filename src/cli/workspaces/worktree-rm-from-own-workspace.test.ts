import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeRequestSelection } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const WORKTREE_ID = 'repo-1::/work/probe'

/** Runs `worktree rm` from a terminal inside the target against a host advertising `capabilities`. */
async function runRmFromOwnTerminal(selector: string, capabilities: string[]) {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_self')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  // Any of these makes the client remote, and a remote client never looks for its caller.
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  const sent: { method: string; params: unknown }[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(
    async (method, params, options?: { requestSelection?: RuntimeRequestSelection }) => {
      let result: unknown
      if (method === 'worktree.show') {
        result = { worktree: { id: WORKTREE_ID, path: '/work/probe', hostId: 'local' } }
      } else if (method === 'terminal.show') {
        const folder = selector.startsWith('folder:')
        result = {
          terminal: { worktreeId: folder ? selector : WORKTREE_ID, executionHostId: 'local' }
        }
      } else if (method === 'status.get') {
        result = { capabilities }
      } else if (method === 'worktree.rm') {
        // The transport asks for params once the host status arrives; a refusal stops the send.
        const selected = options?.requestSelection?.paramsForStatus({ capabilities }) ?? params
        sent.push({ method, params: selected })
        result = { removed: false, removing: true, stopsCaller: true }
      } else if (method === 'folderWorkspace.delete') {
        sent.push({ method, params })
        result = { deleted: false, removing: true, stopsCaller: true }
      } else {
        throw new Error(`unexpected ${method}`)
      }
      return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
    }
  )
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await runCliMain(['worktree', 'rm', '--worktree', selector], process.cwd())
  return sent
}

it('sends nothing to an older host that would stop the calling terminal before replying', async () => {
  expect(await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, [])).toEqual([])
  expect(process.exitCode).toBe(1)

  vi.restoreAllMocks()
  process.exitCode = undefined
  expect(
    await runRmFromOwnTerminal('folder:f1', [
      FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY
    ])
  ).toEqual([])
  expect(process.exitCode).toBe(1)
})
