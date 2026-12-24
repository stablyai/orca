import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import {
  downloadHostOrcaUpdate,
  readHostOrcaUpdate,
  readHostOrcaUpdateState,
  recheckHostOrcaUpdate,
  refreshHostOrcaRestartImpact,
  restartHostOrcaUpdate,
  settleHostOrcaUpdate,
  subscribeHostOrcaUpdate
} from './host-orca-update'
import { hostOrcaUpdateKey } from './host-orca-update-transport'

type FakeHost = {
  appVersion: string
  runtimeId: string
  status: {
    state: string
    version?: string
    failurePhase?: 'download' | 'install'
    message?: string
    delayedUpdate?: { version: string; releasedAt: string; availableAt: string; delayDays: number }
  }
  ssh: string[]
  support: { installMode: string; automatic: boolean; reason: string; manualOnly?: boolean }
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
    support: { installMode: 'interactive', automatic: true, reason: 'available' },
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
    const { appVersion, runtimeId, support, status } = host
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

  it('refuses stale Download, Retry, and Restart after restart and recovers via recheck', async () => {
    const { host, rpc, connections } = computer('h-stale')
    const calls: string[] = []
    const send = rpc.sendRequest
    rpc.sendRequest = async (method: string, params?: unknown) => {
      calls.push(method)
      return send(method, params)
    }
    const entryOf = (id: string) => readHostOrcaUpdateState(id).entry

    await readHostOrcaUpdate(rpc, 'h-stale')
    host.runtimeId = 'r2'
    calls.length = 0
    await downloadHostOrcaUpdate(connections, 'h-stale', 'Mac')
    expect(entryOf('h-stale')?.error).toBe('remote_update_runtime_changed')
    expect(calls).toEqual(['updater.getStatus'])

    calls.length = 0
    await downloadHostOrcaUpdate(connections, 'h-stale', 'Mac')
    expect(entryOf('h-stale')?.error).toBe('remote_update_runtime_changed')
    expect(calls).toEqual(['updater.getStatus'])

    // Check again on an idle restarted host settles to current without reusing r1.
    host.status = { state: 'idle' }
    await recheckHostOrcaUpdate(connections, 'h-stale', 'Mac')
    expect(entryOf('h-stale')).toMatchObject({ phase: 'current', runtimeId: 'r2' })

    const { host: h2, rpc: rpc2, connections: c2 } = computer('h-stale-restart')
    await readHostOrcaUpdate(rpc2, 'h-stale-restart')
    await downloadHostOrcaUpdate(c2, 'h-stale-restart', 'Mac')
    h2.runtimeId = 'r2'
    await restartHostOrcaUpdate(c2, 'h-stale-restart')
    expect(entryOf('h-stale-restart')?.error).toBe('remote_update_runtime_changed')
    expect(h2.lastInstallParams).toBeUndefined()

    // Check again when restarted host offers an update clears stale entry so Download can proceed.
    h2.status = { state: 'available', version: '2.0.0' }
    await recheckHostOrcaUpdate(c2, 'h-stale-restart', 'Mac')
    expect(entryOf('h-stale-restart')).toBeNull()
    expect(readHostOrcaUpdateState('h-stale-restart').snapshot?.runtimeId).toBe('r2')
  })

  it('avoids duplicate getStatus on relayed servers and handles recheck failures and mid-poll restarts', async () => {
    const { rpc, connections } = computer('h-relayed')
    const calls: string[] = []
    const send = rpc.sendRequest
    rpc.sendRequest = async (method: string, params?: unknown) => {
      calls.push(method)
      return send(method, params)
    }
    const key = hostOrcaUpdateKey('h-relayed', 'runtime:srv-1')
    await readHostOrcaUpdate(rpc, key)
    calls.length = 0
    await downloadHostOrcaUpdate(connections, key, 'Server')
    expect(calls.slice(0, 2)).toEqual(['updater.getStatus', 'updater.check'])

    // Pre-snapshot check rejection keeps needsRecheck so Check again stays available.
    const { host: h3, rpc: rpc3, connections: c3 } = computer('h-recheck-err')
    await readHostOrcaUpdate(rpc3, 'h-recheck-err')
    h3.runtimeId = 'r2'
    await downloadHostOrcaUpdate(c3, 'h-recheck-err', 'Mac')
    const baseSend = rpc3.sendRequest
    rpc3.sendRequest = async (method: string, params?: unknown) => {
      if (method === 'updater.check') {
        throw new Error('host_not_connected')
      }
      return baseSend(method, params)
    }
    await recheckHostOrcaUpdate(c3, 'h-recheck-err', 'Mac')
    expect(readHostOrcaUpdateState('h-recheck-err').entry).toMatchObject({
      phase: 'failed',
      error: 'host_not_connected',
      needsRecheck: true,
      targetVersion: '2.0.0'
    })

    // Mid-poll restart from r2 -> r3 preserves targetVersion and reports runtime_changed, not r3 idle/error.
    let polled = false
    rpc3.sendRequest = async (method: string, params?: unknown) => {
      if (method === 'updater.check') {
        h3.status = { state: 'checking' }
      } else if (method === 'updater.getStatus' && !polled) {
        polled = true
        h3.runtimeId = 'r3'
        h3.status = { state: 'idle' }
      }
      return baseSend(method, params)
    }
    await recheckHostOrcaUpdate(c3, 'h-recheck-err', 'Mac')
    expect(readHostOrcaUpdateState('h-recheck-err').entry).toMatchObject({
      phase: 'failed',
      error: 'remote_update_runtime_changed',
      needsRecheck: true,
      targetVersion: '2.0.0'
    })
  })

  it('publishes not-available transitions when delayedUpdate appears or clears', async () => {
    const { host, rpc } = computer('h-delayed')
    const delayedUpdate = {
      version: '2.0.0',
      releasedAt: '2026-12-10T00:00:00Z',
      availableAt: '2026-12-17T00:00:00Z',
      delayDays: 7
    }
    const plain = { state: 'not-available' }
    const published: unknown[] = []
    const stop = subscribeHostOrcaUpdate('h-delayed', () =>
      published.push(readHostOrcaUpdateState('h-delayed').snapshot?.status)
    )
    for (const status of [plain, { ...plain, delayedUpdate }, plain]) {
      host.status = status
      await readHostOrcaUpdate(rpc, 'h-delayed')
    }
    stop()
    expect(published).toEqual([plain, { ...plain, delayedUpdate }, plain])
  })

  it('keeps manualOnly so a server that can never update remotely is not called merely old', async () => {
    const { host, rpc } = computer('h-manual-only')
    host.support = { ...host.support, automatic: false, manualOnly: true }
    await readHostOrcaUpdate(rpc, 'h-manual-only')
    expect(readHostOrcaUpdateState('h-manual-only').snapshot?.support).toEqual(host.support)
  })
})
