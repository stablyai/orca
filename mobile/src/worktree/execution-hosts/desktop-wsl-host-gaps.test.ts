import { describe, expect, it } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { relayHostsListRead } from './server-workspace-operations'
import { desktopWslHostGapName, desktopWslHostGaps } from './server-host-health'

// The phone's own read of a mobileRelay.hosts.list reply.
function phoneReads(hosts: Record<string, unknown>[]): readonly MobileRelayHost[] {
  const reply: RpcResponse = {
    id: 'rpc-1',
    ok: true,
    result: { hosts },
    _meta: { runtimeId: 'r' }
  }
  const answer = relayHostsListRead.interpret(reply)
  if (!answer.accepted) {
    throw new Error('hosts list refused')
  }
  return answer.value
}

// As the desktop sends a WSL host with no status: health 'connecting', relay 'unavailable'
// (pinned desktop-side in mobile-relay-host-descriptions.test.ts).
const statusless = {
  hostId: 'runtime:env-wsl',
  label: 'Ubuntu',
  health: 'connecting',
  relay: 'unavailable',
  wsl: { distro: 'Ubuntu-24.04' }
}

function gapsOf(host: Record<string, unknown>, rows: { hostId?: string }[] = []) {
  return desktopWslHostGaps(phoneReads([host]), rows, 'connected').map(
    ({ reason, distro, label }) => ({ reason, distro, label })
  )
}

describe('desktopWslHostGaps', () => {
  it('reports stopped and unconnected WSL hosts though they read connecting', () => {
    expect(gapsOf({ ...statusless, stoppedOnDesktop: true })).toEqual([
      { reason: 'stopped', distro: 'Ubuntu-24.04', label: 'Ubuntu' }
    ])
    expect(gapsOf({ ...statusless, unavailableOnDesktop: true })[0]?.reason).toBe('unavailable')
  })

  it('names an older desktop’s host by its label when it sends no distro', () => {
    const { wsl: _wsl, ...older } = statusless
    expect(gapsOf({ ...older, stoppedOnDesktop: true })).toEqual([
      { reason: 'stopped', distro: undefined, label: 'Ubuntu' }
    ])
    const named = (host: Record<string, unknown>) =>
      desktopWslHostGaps(phoneReads([host]), [], 'connected').map((gap) =>
        desktopWslHostGapName(gap, (key, _fallback, options) => `${key}:${String(options?.distro)}`)
      )
    expect(named({ ...older, stoppedOnDesktop: true })).toEqual(['Ubuntu'])
    expect(named({ ...statusless, stoppedOnDesktop: true })).toEqual([
      'worktree.desktopWslHostNotice.distroHost:Ubuntu-24.04'
    ])
  })

  it('reports an outdated WSL host that lists no rows', () => {
    const outdated = {
      ...statusless,
      health: 'available',
      relay: 'update-needed'
    }
    expect(gapsOf(outdated)[0]?.reason).toBe('update-needed')
    expect(gapsOf(outdated, [{ hostId: statusless.hostId }])).toEqual([])
  })

  it('leaves out a host whose retained rows are still listed', () => {
    expect(
      gapsOf({ ...statusless, stoppedOnDesktop: true }, [{ hostId: statusless.hostId }])
    ).toEqual([])
  })

  it('leaves out an unflagged WSL host and any other server', () => {
    expect(gapsOf(statusless)).toEqual([])
    expect(gapsOf({ ...statusless, health: 'available', relay: 'ready' })).toEqual([])
    const { wsl: _wsl, ...sshServer } = statusless
    expect(gapsOf({ ...sshServer, health: 'blocked', relay: 'update-needed' })).toEqual([])
  })

  it('says nothing while the phone is not connected to the desktop', () => {
    const hosts = phoneReads([{ ...statusless, stoppedOnDesktop: true }])
    for (const connState of ['connecting', 'reconnecting', 'disconnected'] as const) {
      expect(desktopWslHostGaps(hosts, [], connState)).toEqual([])
    }
  })
})
