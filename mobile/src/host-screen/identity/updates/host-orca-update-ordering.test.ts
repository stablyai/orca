import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import {
  downloadHostOrcaUpdate,
  readHostOrcaUpdate,
  readHostOrcaUpdateState,
  refreshHostOrcaRestartImpact,
  restartHostOrcaUpdate,
  settleHostOrcaUpdate
} from './host-orca-update'

type FakeHost = {
  appVersion: string
  runtimeId: string
  status: {
    state: string
    version?: string
    failurePhase?: 'download' | 'install'
    message?: string
  }
  ssh: string[]
  lastInstallParams?: unknown
  /** Keeps one method's reply back until released; `reached` once it was asked. */
  hold: { method: string; release: Promise<void>; reached: boolean } | null
}

// A computer whose updater offers 2.0.0 and restarts onto it.
function computer(hostId: string) {
  const host: FakeHost = {
    appVersion: '1.0.0',
    runtimeId: 'r1',
    status: { state: 'available', version: '2.0.0' },
    ssh: [],
    hold: null
  }
  const answer = (method: string): unknown => {
    if (method === 'updater.download') {
      host.status = { state: 'downloaded', version: '2.0.0' }
    } else if (method === 'updater.install') {
      // The new process is up by the restart wait's first read, so nothing waits on its poll.
      Object.assign(host, { appVersion: '2.0.0', runtimeId: 'r2', status: { state: 'idle' } })
      return { accepted: true, fromVersion: '1.0.0', targetVersion: '2.0.0', runtimeId: 'r1' }
    } else if (method === 'updater.restartImpact') {
      const plainSshTerminals = host.ssh.map((targetId) => ({ targetId, label: targetId }))
      return { chats: [], terminalPtyIds: [], plainSshTerminals }
    }
    const { appVersion, runtimeId, status } = host
    const support = { installMode: 'interactive', automatic: true, reason: 'available' }
    return { appVersion, runtimeId, support, status }
  }
  const client = {
    sendRequest: async (method: string, params?: unknown) => {
      if (method === 'updater.install') {
        host.lastInstallParams = params
      }
      // The host answers as it stands when asked, however late the reply arrives.
      const result = answer(method)
      const hold = host.hold
      if (hold?.method === method) {
        hold.reached = true
        await hold.release
      }
      return { id: method, ok: true, result }
    },
    getState: () => 'connected',
    notifyForeground: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store only sends requests and reads state.
  const rpc = client as unknown as RpcClient
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store only looks up, holds and releases clients.
  const connections = {
    getAllClients: () => [{ hostId, client: rpc }],
    acquire: () => {},
    release: () => {}
  } as unknown as RpcClientContextValue
  return { host, rpc, connections }
}

function held(host: FakeHost, method: string) {
  let release = () => {}
  const hold = {
    method,
    release: new Promise<void>((resolve) => (release = resolve)),
    reached: false
  }
  host.hold = hold
  return { hold, release }
}

const sshShown = (hostId: string) => {
  const impact = readHostOrcaUpdateState(hostId).impact
  return impact?.state === 'ready' ? impact.impact.plainSshTerminals?.map((t) => t.targetId) : []
}

describe('Orca update store: the newest answer wins', () => {
  it('closing a finished sheet keeps a newer version a later read showed', async () => {
    const { host, rpc, connections } = computer('h-close')
    await readHostOrcaUpdate(rpc, 'h-close')
    await downloadHostOrcaUpdate(connections, 'h-close', 'Mac')
    await restartHostOrcaUpdate(connections, 'h-close')
    expect(host.lastInstallParams).toEqual({ expectedVersion: '2.0.0' })
    // Another client moves the computer on while the "Updated" sheet is still open.
    Object.assign(host, { appVersion: '3.0.0', runtimeId: 'r3', status: { state: 'idle' } })
    await readHostOrcaUpdate(rpc, 'h-close')
    settleHostOrcaUpdate('h-close')
    expect(readHostOrcaUpdateState('h-close').snapshot?.appVersion).toBe('3.0.0')
  })

  it("a late Restart recheck never replaces a newer sheet refresh's list", async () => {
    const { host, rpc, connections } = computer('h-impact')
    await readHostOrcaUpdate(rpc, 'h-impact')
    await downloadHostOrcaUpdate(connections, 'h-impact', 'Mac')
    host.ssh = ['a']
    const { hold, release } = held(host, 'updater.restartImpact')
    const restart = restartHostOrcaUpdate(connections, 'h-impact')
    await vi.waitFor(() => expect(hold.reached).toBe(true))
    host.hold = null
    host.ssh = ['a', 'b']
    await refreshHostOrcaRestartImpact(connections, 'h-impact')
    release()
    await restart
    expect(sshShown('h-impact')).toEqual(['a', 'b'])
  })

  it('preserves post-rollback failurePhase and version so mobile surfaces restart rollback errors', async () => {
    const { host, rpc } = computer('h-rollback')
    host.status = {
      state: 'error',
      message: 'Rolled back after failed candidate health check',
      failurePhase: 'install',
      version: '2.0.0'
    }
    await readHostOrcaUpdate(rpc, 'h-rollback')
    expect(readHostOrcaUpdateState('h-rollback').snapshot?.status).toEqual({
      state: 'error',
      message: 'Rolled back after failed candidate health check',
      failurePhase: 'install',
      version: '2.0.0'
    })
  })
})
