import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcFailure } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const storeState = vi.hoisted(() => ({
  sshConnectionStates: new Map<string, unknown>()
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))

const { toast } = await import('sonner')
const { RuntimeRpcCallError } = await import('@/runtime/rpc/calls/runtime-rpc-result')
const { SshConnectUiTimeoutError } = await import('@/ssh/ssh-connect-ui-timeout')
const { toastHostConnectFailure } = await import('./new-workspace-composer-host-connect-failure')

const ssh = { kind: 'ssh', targetId: 'target-1' } as const
const runtime = { kind: 'runtime', environmentId: 'env-1' } as const

beforeEach(() => {
  vi.mocked(toast.error).mockClear()
  storeState.sshConnectionStates = new Map()
})

describe('toastHostConnectFailure', () => {
  it('strips the Electron wrapper from an SSH rejection', () => {
    toastHostConnectFailure(
      ssh,
      new Error("Error invoking remote method 'ssh:connect': Error: Permission denied (publickey)")
    )
    expect(toast.error).toHaveBeenCalledWith('Permission denied (publickey)')
  })

  it('prefers the failure text main published for the SSH target', () => {
    storeState.sshConnectionStates = new Map([
      [
        'target-1',
        {
          targetId: 'target-1',
          status: 'error',
          error: 'Host key changed. Remove the old key and retry.',
          reconnectAttempt: 0
        }
      ]
    ])
    toastHostConnectFailure(ssh, new Error("Error invoking remote method 'ssh:connect': Error: x"))
    expect(toast.error).toHaveBeenCalledWith('Host key changed. Remove the old key and retry.')
  })

  it('keeps the UI timeout text even when the target has a published error', () => {
    storeState.sshConnectionStates = new Map([
      [
        'target-1',
        { targetId: 'target-1', status: 'error', error: 'stale failure', reconnectAttempt: 0 }
      ]
    ])
    toastHostConnectFailure(ssh, new SshConnectUiTimeoutError())
    expect(toast.error).toHaveBeenCalledWith(
      'Connection timed out. It may still be connecting in the background.'
    )
  })

  it('strips the Electron wrapper from a runtime connect rejection', () => {
    toastHostConnectFailure(
      runtime,
      new Error("Error invoking remote method 'runtimeEnvironments:connect': Error: No such host")
    )
    expect(toast.error).toHaveBeenCalledWith('No such host')
  })

  it('shows the generic fallback for a non-Error runtime rejection', () => {
    toastHostConnectFailure(runtime, 'boom')
    expect(toast.error).toHaveBeenCalledWith('Connection failed')
  })

  it('keeps a typed runtime failure message untouched', () => {
    const response: RuntimeRpcFailure = {
      id: 'rpc-1',
      ok: false,
      error: { code: 'unavailable', message: 'Host said:\nline two' }
    }
    toastHostConnectFailure(runtime, new RuntimeRpcCallError(response))
    expect(toast.error).toHaveBeenCalledWith('Host said:\nline two')
  })
})
