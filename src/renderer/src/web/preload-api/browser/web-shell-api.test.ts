import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const { state, session, client } = vi.hoisted(() => {
  type MockEnvironment = { id: string; pairingRevision?: number; createdAt?: number }
  type MockClient = {
    call: ReturnType<
      typeof vi.fn<(method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>>
    >
  }
  const initialClient: MockClient = {
    call: vi.fn<(method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>>()
  }
  const initialEnv: MockEnvironment = { id: 'web-env-1', pairingRevision: 1, createdAt: 1 }
  const runtimeState: {
    activeClient: MockClient | null
    cachedDetectedWorktrees: { loadedAt: number; worktrees: unknown[] } | null
  } = {
    activeClient: initialClient,
    cachedDetectedWorktrees: null
  }
  const activeSession: {
    environment: MockEnvironment | null
    clientByEnv: WeakMap<MockEnvironment, MockClient>
  } = {
    environment: initialEnv,
    clientByEnv: new WeakMap([[initialEnv, initialClient]])
  }
  return { state: runtimeState, session: activeSession, client: initialClient }
})

vi.mock('../../runtime/client/web-runtime-session', () => ({
  webRuntimeState: state,
  manuallyDisconnectedEnvironmentIds: new Set<string>(),
  manuallyDisconnectedResponse: () => ({
    id: 'disconnected',
    ok: false,
    error: { code: 'disconnected', message: 'Runtime manually disconnected' }
  }),
  getClientForEnvironment: (env: { id: string }) => {
    const bound = session.clientByEnv.get(env) ?? state.activeClient
    if (!bound) {
      throw new Error('No active runtime client')
    }
    return bound
  },
  requireActiveEnvironment: () => {
    if (!session.environment) {
      throw new Error('Pair this web client with an Orca server first.')
    }
    return session.environment
  },
  requireActiveEnvironmentOrNull: () => session.environment,
  assertActiveEnvironment: (expectedId: string) => {
    if (session.environment?.id !== expectedId) {
      throw new Error('The paired Orca server changed while the request was in progress.')
    }
  },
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
  const initialEnv = { id: 'web-env-1', pairingRevision: 1, createdAt: 1 }
  session.environment = initialEnv
  session.clientByEnv = new WeakMap([[initialEnv, client]])
  state.activeClient = client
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

  it('classifies ENOTDIR from stat and realpath as absence in both pathExists and pathsExist', async () => {
    installRuntimeFiles(
      { [`id:${WORKTREE.id}`]: new Set(['src/index.ts']) },
      {
        [`id:${WORKTREE.id}:file.txt/child`]: {
          code: 'runtime_error',
          message: "ENOTDIR: not a directory, stat '/srv/repo/file.txt/child'"
        },
        [`id:${WORKTREE.id}:file.txt/deep`]: {
          code: 'runtime_error',
          message: "ENOTDIR: not a directory, realpath '/srv/repo/file.txt/deep'"
        }
      }
    )
    const shell = createShellApi()

    await expect(shell.pathExists!('/srv/repo/file.txt/child')).resolves.toBe(false)
    await expect(
      shell.pathsExist!([
        '/srv/repo/file.txt/child',
        '/srv/repo/file.txt/deep',
        '/srv/repo/src/index.ts'
      ])
    ).resolves.toEqual([false, false, true])
  })

  it('preserves permission errors even when the pathname contains missing-path phrases', async () => {
    const statError = "EACCES: permission denied, stat '/srv/repo/not found/secret'"
    const realpathError = "EACCES: permission denied, realpath '/srv/repo/no such file/secret'"
    installRuntimeFiles(
      { [`id:${WORKTREE.id}`]: new Set(['src/index.ts']) },
      {
        [`id:${WORKTREE.id}:not found/secret`]: {
          code: 'runtime_error',
          message: statError
        },
        [`id:${WORKTREE.id}:no such file/secret`]: {
          code: 'runtime_error',
          message: realpathError
        }
      }
    )
    const shell = createShellApi()

    await expect(shell.pathExists!('/srv/repo/not found/secret')).rejects.toThrow(statError)
    await expect(
      shell.pathsExist!(['/srv/repo/not found/secret', '/srv/repo/no such file/secret'])
    ).resolves.toEqual([{ error: statError }, { error: realpathError }])
  })

  it('refuses stale batch work without probing the new runtime after a mid-batch re-pair', async () => {
    const clientB = {
      call: vi.fn<(method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>>()
    }
    const pendingRejects: ((reason: Error) => void)[] = []
    client.call.mockImplementation(async (method, params): Promise<RuntimeRpcResponse<unknown>> => {
      if (method === 'repo.list') {
        return ok('repo-list', { repos: [{ id: 'repo-1' }] })
      }
      if (method === 'worktree.detectedList') {
        return ok('wt-repo-1', {
          repoId: 'repo-1',
          authoritative: true,
          source: 'git',
          worktrees: [WORKTREE]
        })
      }
      if (method === 'files.stat') {
        return new Promise((_resolve, reject) => {
          pendingRejects.push(reject)
          if (pendingRejects.length === 8) {
            // Re-pair to runtime B while 8 stats are in flight and 2 paths remain queued.
            const envB = { id: 'web-env-2', pairingRevision: 2, createdAt: 2 }
            state.cachedDetectedWorktrees = null
            session.environment = envB
            session.clientByEnv.set(envB, clientB)
            state.activeClient = clientB
            for (const rejectPending of pendingRejects) {
              rejectPending(new Error('Remote Orca runtime connection closed.'))
            }
          }
        })
      }
      throw new Error(`Unexpected RPC method: ${method} (${JSON.stringify(params)})`)
    })

    const shell = createShellApi()
    const batch = Array.from({ length: 10 }, (_, idx) => `/srv/repo/file-${idx}.ts`)

    await expect(shell.pathsExist!(batch)).rejects.toThrow(
      'The paired Orca server changed while the request was in progress.'
    )
    expect(clientB.call).not.toHaveBeenCalled()
  })

  it('refuses stale single-path stat after same-server re-pair between discovery and stat', async () => {
    const clientB = {
      call: vi.fn<(method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>>()
    }
    client.call.mockImplementation(async (method): Promise<RuntimeRpcResponse<unknown>> => {
      if (method === 'repo.list') {
        return ok('repo-list', { repos: [{ id: 'repo-1' }] })
      }
      if (method === 'worktree.detectedList') {
        const result = ok('wt-repo-1', {
          repoId: 'repo-1',
          authoritative: true,
          source: 'git',
          worktrees: [WORKTREE]
        })
        // Re-pair the same server id with a new revision before files.stat runs.
        const nextSameServer = { id: 'web-env-1', pairingRevision: 2, createdAt: 2 }
        state.cachedDetectedWorktrees = null
        session.environment = nextSameServer
        session.clientByEnv.set(nextSameServer, clientB)
        state.activeClient = clientB
        return result
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    })

    const shell = createShellApi()
    await expect(shell.pathExists!('/srv/repo/src/index.ts')).rejects.toThrow(
      'The paired Orca server changed while the request was in progress.'
    )
    expect(clientB.call).not.toHaveBeenCalled()
  })
})
