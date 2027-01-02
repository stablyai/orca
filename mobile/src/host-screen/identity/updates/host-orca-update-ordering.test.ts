import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import {
  downloadHostOrcaUpdate,
  readHostOrcaUpdate,
  readHostOrcaUpdateState,
  recheckHostOrcaUpdate,
  refreshHostOrcaRestartImpact,
  restartHostOrcaUpdate
} from './host-orca-update'
import { canServerUpdateItself } from '#shared/remote-runtime/host-catalog/remote-server-update'
import { hostOrcaUpdateSheetActions } from './host-orca-update-run'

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
  support: {
    installMode: string
    automatic: boolean
    reason: string
    manualOnly?: boolean
    distribution?: { kind: string; arch: string }
  }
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

// Lost on the way in, a server that restarts itself would show no switch to stop it.
it('tells a server that updates itself from an app serving as one', async () => {
  const updatesItself = async (kind?: string) => {
    const hostId = `h-itself-${kind}`
    const { host, rpc } = computer(hostId)
    host.support = {
      installMode: 'supervised-headless-serve',
      automatic: true,
      reason: 'available',
      ...(kind ? { distribution: { kind, arch: 'x64' } } : {})
    }
    await readHostOrcaUpdate(rpc, hostId)
    return canServerUpdateItself(readHostOrcaUpdateState(hostId).snapshot?.support)
  }
  expect(await updatesItself('server')).toBe(true)
  expect(await updatesItself('app')).toBe(false)
  expect(await updatesItself()).toBe(false)
})

describe('Orca update store: the newest answer wins', () => {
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

  it('never stops work that started while waiting for quiet, and restarts once it ends', async () => {
    vi.useFakeTimers()
    try {
      const { host, rpc, connections } = computer('h-wait')
      const actions = hostOrcaUpdateSheetActions(connections, 'h-wait', 'Mac')
      host.ssh = ['a']
      await readHostOrcaUpdate(rpc, 'h-wait')
      actions.onUpdate()
      await vi.advanceTimersByTimeAsync(0)
      actions.onRestartWhenQuiet()
      host.ssh = ['a', 'b']
      await vi.advanceTimersByTimeAsync(15_000)
      actions.onRestartNow()
      await vi.advanceTimersByTimeAsync(0)
      expect(host.appVersion).toBe('1.0.0')
      expect(sshShown('h-wait')).toEqual(['a', 'b'])

      actions.onRestartWhenQuiet()
      host.ssh = []
      const { hold, release } = held(host, 'updater.restartImpact')
      await vi.advanceTimersByTimeAsync(15_000)
      expect(hold.reached).toBe(true)
      host.hold = null
      host.ssh = ['c']
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(host.appVersion).toBe('1.0.0')
      host.ssh = []
      await vi.advanceTimersByTimeAsync(15_000)
      expect(host.appVersion).toBe('2.0.0')
    } finally {
      vi.useRealTimers()
    }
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
})
