import { describe, expect, it } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { relayHostsListRead } from './server-workspace-operations'
import { desktopWslHostGaps } from './server-host-health'

// What the desktop's mobileRelay.hosts.list answers, read the way the phone reads it.
function relayedHosts(hosts: Record<string, unknown>[]): readonly MobileRelayHost[] {
  const reply: RpcResponse = { id: 'rpc-1', ok: true, result: { hosts }, _meta: { runtimeId: 'r' } }
  const answer = relayHostsListRead.interpret(reply)
  if (!answer.accepted) {
    throw new Error('hosts list refused')
  }
  return answer.value
}

const wslHost = {
  hostId: 'runtime:env-wsl',
  label: 'Ubuntu (WSL)',
  health: 'disconnected',
  relay: 'unavailable',
  wsl: { distro: 'Ubuntu' }
}

function gapsOf(host: Record<string, unknown>, rows: { hostId?: string }[] = []) {
  return desktopWslHostGaps(relayedHosts([host]), rows, 'connected').map(
    ({ reason, distro, label }) => ({ reason, distro, label })
  )
}

describe('desktopWslHostGaps', () => {
  it('reports a stopped, unconnected or outdated WSL host that lists no rows', () => {
    expect(gapsOf({ ...wslHost, stoppedOnDesktop: true })).toEqual([
      { reason: 'stopped', distro: 'Ubuntu', label: 'Ubuntu (WSL)' }
    ])
    expect(gapsOf({ ...wslHost, unavailableOnDesktop: true })[0]?.reason).toBe('unavailable')
    expect(gapsOf({ ...wslHost, health: 'blocked', relay: 'update-needed' })[0]?.reason).toBe(
      'update-needed'
    )
  })

  it('names an older desktop’s host by its label when it sends no distro', () => {
    const { wsl: _wsl, ...olderHost } = wslHost
    expect(gapsOf({ ...olderHost, stoppedOnDesktop: true })).toEqual([
      { reason: 'stopped', distro: undefined, label: 'Ubuntu (WSL)' }
    ])
  })

  it('leaves out a host whose retained rows are still listed', () => {
    expect(gapsOf({ ...wslHost, stoppedOnDesktop: true }, [{ hostId: wslHost.hostId }])).toEqual([])
    expect(
      gapsOf({ ...wslHost, health: 'available', relay: 'update-needed' }, [
        { hostId: wslHost.hostId }
      ])
    ).toEqual([])
  })

  it('leaves out a host the desktop is connecting, a ready host and any other server', () => {
    expect(gapsOf({ ...wslHost, health: 'connecting', unavailableOnDesktop: true })).toEqual([])
    expect(gapsOf({ ...wslHost, health: 'available', relay: 'ready' })).toEqual([])
    const { wsl: _wsl, ...sshServer } = wslHost
    expect(gapsOf({ ...sshServer, health: 'blocked', relay: 'update-needed' })).toEqual([])
  })

  it('says nothing while the phone is not connected to the desktop', () => {
    const hosts = relayedHosts([{ ...wslHost, stoppedOnDesktop: true }])
    for (const connState of ['connecting', 'reconnecting', 'disconnected'] as const) {
      expect(desktopWslHostGaps(hosts, [], connState)).toEqual([])
    }
  })
})
