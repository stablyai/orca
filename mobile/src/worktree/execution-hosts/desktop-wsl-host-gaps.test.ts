import { describe, expect, it } from 'vitest'
import { describeRelayHostListing } from '../../../../src/main/runtime/mobile-desktop-relay/mobile-relay-host-descriptions'
import type { MobileDesktopRelayHostListing } from '../../../../src/main/runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { relayHostsListRead } from './server-workspace-operations'
import { desktopWslHostGapName, desktopWslHostGaps } from './server-host-health'

// The phone's own read of a mobileRelay.hosts.list reply.
function phoneReads(hosts: unknown[]): readonly MobileRelayHost[] {
  const reply: RpcResponse = { id: 'rpc-1', ok: true, result: { hosts }, _meta: { runtimeId: 'r' } }
  const answer = relayHostsListRead.interpret(reply)
  if (!answer.accepted) {
    throw new Error('hosts list refused')
  }
  return answer.value
}

// What the desktop describes for its own status-less WSL environments, as the wire carries it.
function desktopSends(environment: Partial<MobileDesktopRelayHostListing>) {
  const described = describeRelayHostListing({
    environments: [
      { id: 'env-wsl', name: 'Ubuntu', pairingRevision: 1, runtimeId: 'rt-wsl', ...environment }
    ],
    statusByEnvironmentId: new Map(),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  })
  return phoneReads(
    JSON.parse(
      JSON.stringify(described.map(({ environmentId: _id, identity: _identity, ...wire }) => wire))
    )
  )
}

const WSL = { wslDistro: 'Ubuntu-24.04' }

function gapsOf(hosts: readonly MobileRelayHost[], rows: { hostId?: string }[] = []) {
  return desktopWslHostGaps(hosts, rows, 'connected').map(({ reason, distro, label }) => ({
    reason,
    distro,
    label
  }))
}

describe('desktopWslHostGaps', () => {
  it('reports stopped and unconnected WSL hosts as the desktop lists them, health connecting', () => {
    const stopped = desktopSends({ ...WSL, stoppedOnDesktop: true })
    const unavailable = desktopSends({ ...WSL, unavailableOnDesktop: true })
    expect([stopped[0]?.health, unavailable[0]?.health]).toEqual(['connecting', 'connecting'])
    expect(gapsOf(stopped)).toEqual([
      { reason: 'stopped', distro: 'Ubuntu-24.04', label: stopped[0]?.label }
    ])
    expect(gapsOf(unavailable)[0]?.reason).toBe('unavailable')
  })

  it('names an older desktop’s host by its label when it sends no distro', () => {
    const older = desktopSends({ stoppedOnDesktop: true })
    expect(gapsOf(older)).toEqual([{ reason: 'stopped', distro: undefined, label: 'Ubuntu' }])
    const named = (gap: Parameters<typeof desktopWslHostGapName>[0]) =>
      desktopWslHostGapName(gap, (key, _fallback, options) => `${key}:${String(options?.distro)}`)
    const [olderGap] = desktopWslHostGaps(older, [], 'connected')
    const [currentGap] = desktopWslHostGaps(
      desktopSends({ ...WSL, stoppedOnDesktop: true }),
      [],
      'connected'
    )
    expect(olderGap && named(olderGap)).toBe('Ubuntu')
    expect(currentGap && named(currentGap)).toBe(
      'worktree.desktopWslHostNotice.distroHost:Ubuntu-24.04'
    )
  })

  it('leaves out a host the desktop is connecting with no stop or unavailable flag', () => {
    expect(gapsOf(desktopSends(WSL))).toEqual([])
  })

  it('reports an outdated WSL host that lists no rows', () => {
    const outdated = phoneReads([
      {
        hostId: 'runtime:env-wsl',
        label: 'Ubuntu',
        health: 'available',
        relay: 'update-needed',
        wsl: { distro: 'Ubuntu' }
      }
    ])
    expect(gapsOf(outdated)[0]?.reason).toBe('update-needed')
    expect(gapsOf(outdated, [{ hostId: 'runtime:env-wsl' }])).toEqual([])
  })

  it('leaves out a host whose retained rows are still listed', () => {
    const stopped = desktopSends({ ...WSL, stoppedOnDesktop: true })
    expect(gapsOf(stopped, [{ hostId: stopped[0]?.hostId }])).toEqual([])
  })

  it('leaves out a ready host and any other server', () => {
    const hosts = phoneReads([
      {
        hostId: 'runtime:env-wsl',
        label: 'U',
        health: 'available',
        relay: 'ready',
        wsl: { distro: 'U' }
      },
      { hostId: 'runtime:env-ssh', label: 'Box', health: 'blocked', relay: 'update-needed' }
    ])
    expect(gapsOf(hosts)).toEqual([])
  })

  it('says nothing while the phone is not connected to the desktop', () => {
    const hosts = desktopSends({ ...WSL, stoppedOnDesktop: true })
    for (const connState of ['connecting', 'reconnecting', 'disconnected'] as const) {
      expect(desktopWslHostGaps(hosts, [], connState)).toEqual([])
    }
  })
})
