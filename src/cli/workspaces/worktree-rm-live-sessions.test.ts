import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import type { RuntimeRequestSelection } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REFUSE_LIVE_SESSIONS_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const WORKTREE_ID = 'repo-1::/work/scratch'
const CAPABILITIES = [
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REFUSE_LIVE_SESSIONS_RUNTIME_CAPABILITY
]

function stubOutsideWorkspaceEnv(): void {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_PANE', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
}

it('sends refuseLiveSessions without --force and reports worktree_live_sessions as JSON with exit 1', async () => {
  stubOutsideWorkspaceEnv()
  const sent: unknown[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(
    async (method, params, options?: { requestSelection?: RuntimeRequestSelection }) => {
      if (method === 'worktree.show') {
        return {
          id: 'show',
          ok: true,
          result: { worktree: { id: WORKTREE_ID, path: '/work/scratch', hostId: 'local' } },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'worktree.rm') {
        const selected =
          options?.requestSelection?.paramsForStatus({ capabilities: CAPABILITIES }) ?? params
        sent.push(selected)
        throw new RuntimeRpcFailureError({
          id: 'rm',
          ok: false,
          error: {
            code: 'worktree_live_sessions',
            message: `Refusing to remove worktree ${WORKTREE_ID}: 1 live terminal (term_sleep600) still running. Close them first, or pass --force to remove anyway.`,
            data: {
              worktreeId: WORKTREE_ID,
              terminals: [{ id: 'term_sleep600', handle: 'term_sleep600' }],
              agentSessions: [],
              nextSteps: [
                'Close live terminals and agent sessions, then retry.',
                'Or re-run with --force to remove anyway.'
              ]
            }
          },
          _meta: { runtimeId: 'host' }
        })
      }
      throw new Error(`unexpected ${method}`)
    }
  )
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  await runCliMain(
    ['worktree', 'rm', '--worktree', `id:${WORKTREE_ID}`, '--run-hooks', '--json'],
    process.cwd()
  )

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    worktree: `id:${WORKTREE_ID}`,
    force: false,
    allowUnverifiedPtyStop: false,
    refuseLiveSessions: true,
    runHooks: true
  })
  expect(process.exitCode).toBe(1)
  const output = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(output).toMatchObject({
    ok: false,
    error: {
      code: 'worktree_live_sessions',
      message: expect.stringContaining('term_sleep600'),
      data: {
        terminals: [{ id: 'term_sleep600', handle: 'term_sleep600' }],
        agentSessions: []
      }
    }
  })
})

it('omits refuseLiveSessions and sets force/allowUnverifiedPtyStop when --force is passed', async () => {
  stubOutsideWorkspaceEnv()
  const sent: unknown[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(
    async (method, params, options?: { requestSelection?: RuntimeRequestSelection }) => {
      if (method === 'worktree.show') {
        return {
          id: 'show',
          ok: true,
          result: { worktree: { id: WORKTREE_ID, path: '/work/scratch', hostId: 'local' } },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'worktree.rm') {
        const selected =
          options?.requestSelection?.paramsForStatus({ capabilities: CAPABILITIES }) ?? params
        sent.push(selected)
        return {
          id: 'rm',
          ok: true,
          result: { removed: true, branchDeleted: false, branchDeleteOutcome: 'skipped' },
          _meta: { runtimeId: 'host' }
        }
      }
      throw new Error(`unexpected ${method}`)
    }
  )
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  await runCliMain(
    ['worktree', 'rm', '--worktree', `id:${WORKTREE_ID}`, '--force', '--json'],
    process.cwd()
  )

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    force: true,
    allowUnverifiedPtyStop: true
  })
  expect(sent[0]).not.toHaveProperty('refuseLiveSessions')
  expect(process.exitCode).toBeUndefined()
  expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
    ok: true,
    result: { removed: true }
  })
})
