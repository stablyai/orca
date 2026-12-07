import { describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { relayHostsListRead } from './server-workspace-operations'
import { desktopWslHostNotice } from './desktop-wsl-host-notice'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
const t = (_key: string, fallback: string, options?: Record<string, unknown>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name]))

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

describe('desktopWslHostNotice', () => {
  it('explains a stopped WSL host by its distro and where to start it', () => {
    const hosts = relayedHosts([{ ...wslHost, stoppedOnDesktop: true }])
    expect(desktopWslHostNotice(hosts, 'Workstation', t)).toBe(
      'Projects on WSL distro Ubuntu aren’t available: the distro is stopped. Open Orca on Workstation to start it.'
    )
  })

  it('explains a WSL host the desktop has not connected', () => {
    const hosts = relayedHosts([{ ...wslHost, unavailableOnDesktop: true }])
    expect(desktopWslHostNotice(hosts, '', t)).toBe(
      'Projects on WSL distro Ubuntu aren’t available: your computer isn’t connected to it. Open Orca on your computer to connect it.'
    )
  })

  it('explains a WSL host whose server needs an update', () => {
    const hosts = relayedHosts([
      { ...wslHost, health: 'blocked', relay: 'update-needed', wsl: { distro: 'Debian' } }
    ])
    expect(desktopWslHostNotice(hosts, 'Workstation', t)).toContain(
      'WSL distro Debian aren’t available: its Orca server needs an update'
    )
  })

  it('names an older desktop’s host by its label when it sends no distro', () => {
    const { wsl: _wsl, ...olderHost } = wslHost
    const hosts = relayedHosts([{ ...olderHost, stoppedOnDesktop: true }])
    expect(desktopWslHostNotice(hosts, 'Workstation', t)).toBe(
      'Projects on Ubuntu (WSL) aren’t available: the distro is stopped. Open Orca on Workstation to start it.'
    )
  })

  it('adds nothing for a connected WSL host or any other server', () => {
    const hosts = relayedHosts([
      { ...wslHost, health: 'available', relay: 'ready' },
      { hostId: 'runtime:env-ssh', label: 'Box', health: 'blocked', relay: 'update-needed' }
    ])
    expect(desktopWslHostNotice(hosts, 'Workstation', t)).toBeNull()
  })
})
