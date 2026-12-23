// E9: a paired client's automatic reads (catalog loads, status syncs, tagged as polls) never wake a
// WSL host Orca stopped idle (waking may boot the distro); a person's call through the relay does.
import { describe, expect, it, vi } from 'vitest'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

let next = 0

function idleStoppedHost() {
  const environmentId = `wsl-idle-bg-${++next}`
  noteWslHostIdleStop(environmentId)
  const wakeIdleStopped = vi.fn(async () => true)
  const gate = new WslHostPhoneGate({
    statuses: () => [],
    records: () => [{ environmentId, distro: 'Ubuntu' }],
    // No bridge here: nothing answers, so only a wake could serve the call.
    connector: { get: () => null, reachability: async () => 'unreachable' },
    isEnabled: () => true,
    hasServerFiles: () => true,
    wakeIdleStopped
  })
  return { environmentId, gate, wakeIdleStopped }
}

describe('a relayed request a paired client tagged a poll', () => {
  it.each(['repo.list', 'projectGroup.list', 'status.get'])(
    'never wakes an idle-stopped host for %s',
    async (method) => {
      const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
      await expect(
        gate.requireRunningWithoutStart(environmentId, phoneWakeFor(method, true))
      ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
      expect(wakeIdleStopped).not.toHaveBeenCalled()
    }
  )

  it('still wakes it for a person’s untagged call, even a list', async () => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await gate.requireRunningWithoutStart(environmentId, phoneWakeFor('repo.list'))
    expect(wakeIdleStopped).toHaveBeenCalledWith(environmentId)
  })
})

// A paired desktop's Agent Session History: a person's Refresh, Resume or Delete arrives untagged
// (not idlePassive) and starts the host; the panel's automatic refreshes arrive tagged and never do.
describe('a relayed Agent Session History call', () => {
  const methods = [
    'aiVault.listSessions',
    'aiVault.prepareSessionResume',
    'aiVault.deleteSession',
    'aiVault.resolveSessionTitles'
  ]

  it.each(methods)('wakes an idle-stopped host for a person’s %s', async (method) => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await gate.requireRunningWithoutStart(environmentId, phoneWakeFor(method), 'computer')
    expect(wakeIdleStopped).toHaveBeenCalledWith(environmentId)
  })

  it.each(methods)('never wakes it for %s tagged a poll', async (method) => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor(method, true), 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(wakeIdleStopped).not.toHaveBeenCalled()
  })
})

describe('a stream a paired client reopens on its own the moment its host stops', () => {
  it.each([
    'agentSession.subscribeStatus',
    'agentSession.subscribeAvailability',
    'agentSession.subscribeTurnCompletions'
  ])('never wakes an idle-stopped host for %s, tagged or not', async (method) => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor(method))
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(wakeIdleStopped).not.toHaveBeenCalled()
  })

  it('refuses without probing the distro, even with a bridge that still answers', async () => {
    const environmentId = `wsl-idle-bg-${++next}`
    noteWslHostIdleStop(environmentId)
    const reachability = vi.fn(async () => 'available' as const)
    const bridged: WslOrcadConnection = {
      distro: 'Ubuntu',
      environmentId,
      localPort: 4000,
      remotePort: 5000,
      fullVersion: '1.0.0',
      pid: 1,
      linuxUser: null,
      defaultLinuxUser: null,
      pairingOffer: '',
      deferredUpdate: null,
      close: async () => {}
    }
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId, distro: 'Ubuntu' }],
      connector: { get: () => bridged, reachability },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped: async () => true
    })
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor('repo.list', true))
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(reachability).not.toHaveBeenCalled()
  })
})
