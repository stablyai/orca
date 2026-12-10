// E9: a paired client's automatic reads (catalog loads, status syncs, tagged as polls) never wake a
// WSL host Orca stopped idle (waking may boot the distro); a person's call through the relay does.
import { describe, expect, it, vi } from 'vitest'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'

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
