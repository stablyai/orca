import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const { environment, state, client } = vi.hoisted(() => {
  const env = { id: 'web-env-1' }
  const runtimeState: {
    cachedDetectedWorktrees: { loadedAt: number; worktrees: unknown[] } | null
  } = {
    cachedDetectedWorktrees: null
  }
  const rpcClient = {
    call: vi.fn<(method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>>()
  }
  return { environment: env, state: runtimeState, client: rpcClient }
})

vi.mock('../../runtime/client/web-runtime-session', () => ({
  webRuntimeState: state,
  manuallyDisconnectedEnvironmentIds: new Set<string>(),
  manuallyDisconnectedResponse: () => ({
    id: 'disconnected',
    ok: false,
    error: { code: 'disconnected', message: 'Runtime manually disconnected' }
  }),
  getClientForEnvironment: () => client,
  requireActiveEnvironment: () => environment,
  assertActiveEnvironment: () => {},
  runtimeCallQueuePool: {
    enqueue: (_id: string, _method: string, run: () => unknown) => run()
  },
  updateEnvironmentFromResponse: () => {}
}))

import { createShellApi } from './web-shell-api'

const WORKTREE = { id: 'repo-1::/srv/repo', path: '/srv/repo', repoId: 'repo-1' }
const NESTED_WORKTREE = {
  id: 'repo-2::/srv/repo/packages/sub',
  path: '/srv/repo/packages/sub',
  repoId: 'repo-2'
}

const META = { runtimeId: 'rt-1' }

function ok<T>(id: string, result: T): RuntimeRpcResponse<T> {
  return { id, ok: true, result, _meta: META }
}

function fail(id: string, code: string, message: string): RuntimeRpcResponse<never> {
  return { id, ok: false, error: { code, message }, _meta: META }
}

function installRuntimeFiles(
  existingByWorktree: Record<string, ReadonlySet<string>>,
  errorsByKey: Record<string, { code: string; message: string }> = {}
): void {
  client.call.mockImplementation(async (method, params): Promise<RuntimeRpcResponse<unknown>> => {
    if (method === 'repo.list') {
      return ok('repo-list', { repos: [{ id: 'repo-1' }, { id: 'repo-2' }] })
    }
    if (method === 'worktree.detectedList') {
      const repo =
        typeof params === 'object' && params !== null && 'repo' in params ? String(params.repo) : ''
      return ok(`wt-${repo}`, {
        repoId: repo,
        authoritative: true,
        source: 'git',
        worktrees: repo === 'repo-1' ? [WORKTREE] : [NESTED_WORKTREE]
      })
    }
    if (method === 'files.stat') {
      const record =
        typeof params === 'object' && params !== null
          ? (params as { worktree?: unknown; relativePath?: unknown })
          : {}
      const worktree = typeof record.worktree === 'string' ? record.worktree : ''
      const relativePath = typeof record.relativePath === 'string' ? record.relativePath : ''
      const configuredError = errorsByKey[`${worktree}:${relativePath}`]
      if (configuredError) {
        return fail('stat', configuredError.code, configuredError.message)
      }
      if (existingByWorktree[worktree]?.has(relativePath)) {
        return ok('stat', { isFile: true, isDirectory: false, size: 12, mtimeMs: 1 })
      }
      return fail('stat', 'not_found', `ENOENT: no such file or directory, stat '${relativePath}'`)
    }
    throw new Error(`Unexpected RPC method: ${method}`)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  state.cachedDetectedWorktrees = null
})

describe('createShellApi pathExists and pathsExist on paired web runtime', () => {
  it('stats files on the runtime so missing files inside a worktree return false and existing files return true', async () => {
    installRuntimeFiles({
      [`id:${WORKTREE.id}`]: new Set(['', 'src/index.ts']),
      [`id:${NESTED_WORKTREE.id}`]: new Set(['src/nested.ts'])
    })
    const shell = createShellApi()

    await expect(shell.pathExists!('/srv/repo/src/index.ts')).resolves.toBe(true)
    await expect(shell.pathExists!('/srv/repo')).resolves.toBe(true)
    await expect(shell.pathExists!('/srv/repo/packages/sub/src/nested.ts')).resolves.toBe(true)
    await expect(shell.pathExists!('/srv/repo/does-not-exist.ts')).resolves.toBe(false)
    await expect(shell.pathExists!('/etc/hosts')).resolves.toBe(false)
  })

  it('propagates transport and non-missing runtime errors from pathExists instead of returning false', async () => {
    client.call.mockRejectedValueOnce(new Error('Runtime connection closed'))
    const shell = createShellApi()

    await expect(shell.pathExists!('/srv/repo/src/index.ts')).rejects.toThrow(
      'Runtime connection closed'
    )

    installRuntimeFiles(
      { [`id:${WORKTREE.id}`]: new Set(['src/index.ts']) },
      {
        [`id:${WORKTREE.id}:secret.env`]: {
          code: 'internal_error',
          message: 'EACCES: permission denied'
        }
      }
    )
    await expect(shell.pathExists!('/srv/repo/secret.env')).rejects.toThrow(
      'EACCES: permission denied'
    )
  })

  it('returns per-path booleans and errors in pathsExist matching desktop shell:pathsExist', async () => {
    installRuntimeFiles(
      { [`id:${WORKTREE.id}`]: new Set(['src/index.ts']) },
      {
        [`id:${WORKTREE.id}:secret.env`]: {
          code: 'internal_error',
          message: 'EACCES: permission denied'
        }
      }
    )
    const shell = createShellApi()

    await expect(shell.pathsExist!([])).resolves.toEqual([])
    await expect(
      shell.pathsExist!([
        '/srv/repo/src/index.ts',
        '/srv/repo/missing.ts',
        '/etc/hosts',
        '/srv/repo/secret.env',
        '/srv/repo/src/index.ts'
      ])
    ).resolves.toEqual([true, false, false, { error: 'EACCES: permission denied' }, true])
  })

  it('rejects pathsExist when the paired runtime cannot be reached', async () => {
    client.call.mockRejectedValueOnce(new Error('Runtime connection closed'))
    const shell = createShellApi()

    await expect(shell.pathsExist!(['/srv/repo/src/index.ts'])).rejects.toThrow(
      'Runtime connection closed'
    )
  })
})
