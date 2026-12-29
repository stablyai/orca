import { describe, expect, test, vi } from 'vitest'
import { RuntimeRpcCallError } from '../../runtime/rpc/calls/runtime-rpc-result'
import { SSH2_STARTUP_TIMEOUT_MESSAGE } from '../../../../shared/remote-runtime/ssh/ssh-network-failure-vocabulary'
import { provideFocusedHostEnvironmentId } from '../../runtime/rpc/calls/runtime-rpc-background-read'
import { observeRuntimeHostStatusForPendingRemovals } from './pending-runtime-repo-removal-replay'
import {
  isRuntimeHostUnreachableError,
  listPendingRuntimeRepoRemovals,
  recordPendingRuntimeRepoRemoval,
  replayPendingRuntimeRepoRemovals,
  runExclusiveForRuntimeEnvironment
} from './pending-runtime-repo-removals'

function statusProbeFailure(code: string, message: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({ id: 'status.get', ok: false, error: { code, message } })
}

// What ipcRenderer.invoke rejects with when main rethrows an Error: Electron keeps only toString().
function ipcRejection(reason: string): Error {
  return new Error(`Error invoking remote method 'runtimeEnvironments:call': Error: ${reason}`)
}

describe('isRuntimeHostUnreachableError', () => {
  test.each([
    'getaddrinfo ENOTFOUND dev',
    'getaddrinfo EAI_AGAIN dev',
    'connect ECONNREFUSED 127.0.0.1:22',
    'connect ETIMEDOUT 10.20.0.5:22',
    'connect EHOSTUNREACH 10.0.0.9:22',
    'read ECONNRESET',
    SSH2_STARTUP_TIMEOUT_MESSAGE,
    'Timed out while waiting for handshake',
    // System ssh transport (ProxyJump, ProxyCommand, security keys) reports OpenSSH's prose.
    'System SSH probe failed (exit 255). stderr: ssh: Could not resolve hostname dev: nodename nor servname provided, or not known',
    'System SSH probe failed (exit 255). stderr: ssh: connect to host 10.0.0.9 port 22: No route to host',
    'System SSH connection timed out'
  ])('offers local removal for an IPC-stripped SSH dial failure: %s', (reason) => {
    expect(isRuntimeHostUnreachableError(ipcRejection(reason))).toBe(true)
  })

  test.each([
    ipcRejection('All configured authentication methods failed'),
    ipcRejection('Host key verification failed.'),
    ipcRejection(
      'System SSH probe failed (exit 255). stderr: git@dev: Permission denied (publickey).'
    ),
    ipcRejection('XENOTFOUNDX'),
    // Without the IPC prefix the error did not come from main's dial.
    new Error('getaddrinfo ENOTFOUND dev')
  ])('keeps an answered or unrelated failure a refusal: %s', (error) => {
    expect(isRuntimeHostUnreachableError(error)).toBe(false)
  })

  test('a host that answered is not unreachable, whatever its message says', () => {
    expect(
      isRuntimeHostUnreachableError(statusProbeFailure('repo_not_found', 'getaddrinfo ENOTFOUND'))
    ).toBe(false)
    expect(
      isRuntimeHostUnreachableError(statusProbeFailure('runtime_error', 'connect ECONNREFUSED'))
    ).toBe(false)
  })
})

describe('replayPendingRuntimeRepoRemovals', () => {
  test('keeps the owed removal when the SSH host still cannot be dialed', async () => {
    vi.stubGlobal('window', { api: { ui: { set: vi.fn().mockResolvedValue(undefined) } } })
    recordPendingRuntimeRepoRemoval('env-1', 'repo-1')
    const onRefused = vi.fn()

    const outcome = await replayPendingRuntimeRepoRemovals(
      'env-1',
      () => Promise.reject(ipcRejection('getaddrinfo ENOTFOUND dev')),
      onRefused
    )

    expect(outcome).toBe('unreachable')
    expect(onRefused).not.toHaveBeenCalled()
    expect(listPendingRuntimeRepoRemovals('env-1').map((entry) => entry.repoId)).toEqual(['repo-1'])
    vi.unstubAllGlobals()
  })

  // Guards against starting a WSL distro Orca stopped idle: the user's click there was for something else.
  test.each(['wsl:ubuntu', 'relayed-wsl:paired-server:wsl%3AUbuntu'])(
    'keeps an owed removal for %s without asking it to wake',
    async (environmentId) => {
      const calls: { method: string; wake?: boolean; background?: boolean }[] = []
      const call = async (request: (typeof calls)[number]) => {
        calls.push(request)
        return {
          id: 'refused',
          ok: false,
          error: { code: 'runtime_idle_stopped', message: 'This host stopped while idle.' }
        }
      }
      const api = {
        ui: { set: vi.fn().mockResolvedValue(undefined) },
        runtimeEnvironments: { call }
      }
      vi.stubGlobal('window', { api })
      vi.stubGlobal('navigator', { userActivation: { isActive: true } })
      provideFocusedHostEnvironmentId(() => environmentId)
      recordPendingRuntimeRepoRemoval(environmentId, 'repo-1')

      observeRuntimeHostStatusForPendingRemovals({
        environmentId,
        transport: 'ready',
        verification: 'verified',
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1_000,
        status: null
      })
      // Queued behind the replay, so it has settled.
      await runExclusiveForRuntimeEnvironment(environmentId, async () => {})

      expect(calls).not.toEqual([])
      expect(calls.map(({ wake, background }) => ({ wake, background }))).toEqual(
        calls.map(() => ({ wake: undefined, background: true }))
      )
      expect(listPendingRuntimeRepoRemovals(environmentId)).toHaveLength(1)
      provideFocusedHostEnvironmentId(() => null)
      vi.unstubAllGlobals()
    }
  )
})
