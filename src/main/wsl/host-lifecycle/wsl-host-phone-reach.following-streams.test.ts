// E9: a paired client's own stream to an idle-stopped WSL host never wakes it (waking may boot
// the distro); a person's call through the same relay still does.
import { describe, expect, it, vi } from 'vitest'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

let next = 0

function idleStoppedHost() {
  const environmentId = `wsl-idle-${++next}`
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

describe('opening a relayed request on a WSL host Orca stopped idle', () => {
  it('never wakes it for a client-event stream a paired client opened on its own', async () => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor('runtime.clientEvents.subscribe'))
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(wakeIdleStopped).not.toHaveBeenCalled()
  })

  it('wakes it for a person’s call, as before', async () => {
    const { environmentId, gate, wakeIdleStopped } = idleStoppedHost()
    await gate.requireRunningWithoutStart(environmentId, phoneWakeFor('worktree.ps'))
    expect(wakeIdleStopped).toHaveBeenCalledWith(environmentId)
  })
})
