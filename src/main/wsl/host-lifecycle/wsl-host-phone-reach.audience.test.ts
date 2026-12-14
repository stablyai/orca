// A relayed refusal reaches a paired phone or a paired desktop client (another computer). The phone
// keeps its wording; a desktop client is never told it is a phone, nor that it is "your computer"
// (QA: a Mac relayed to a WSL host read "isn’t available from your phone").
import { describe, expect, it, vi } from 'vitest'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
import { WslHostPhoneGate, wslHostPhoneRefusal } from './wsl-host-phone-reach'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

let next = 0

function gateFor(removing = false, state?: 'distro-stopped') {
  const environmentId = `wsl-audience-${++next}`
  const gate = new WslHostPhoneGate({
    // The host's last status: a stopped distro is told as stopped, anything else as unavailable.
    statuses: () => (state ? [{ environmentId, state }] : []),
    records: () => [
      {
        environmentId,
        distro: 'Ubuntu',
        ...(removing
          ? { pendingStop: { since: 0, reason: 'removing', verdict: 'live' as const } }
          : {})
      }
    ],
    connector: { get: () => null, reachability: async () => 'unreachable' },
    isEnabled: () => true,
    hasServerFiles: () => true,
    wakeIdleStopped: async () => false
  })
  return { environmentId, gate }
}

const ON_DESKTOP = {
  unavailable:
    'The WSL host Ubuntu isn’t available from this computer right now. On the computer it runs on, click Start if it’s stopped; otherwise open one of its projects to connect it.',
  stopped:
    'The WSL host Ubuntu is stopped. To start it, click Start or open a new terminal in one of its projects on the computer it runs on.',
  hidden: 'The WSL host Ubuntu is turned off or being removed on the computer it runs on.'
}

describe('a relayed WSL host refusal', () => {
  it('tells a desktop client a host still starting is unavailable from this computer', async () => {
    const { environmentId, gate } = gateFor()
    noteWslHostIdleStop(environmentId)
    await expect(
      gate.requireRunningWithoutStart(environmentId, 'call', 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable', message: ON_DESKTOP.unavailable })
  })

  it('tells a desktop client a host starting or reconnecting is unavailable from this computer', async () => {
    // Not idle-stopped: the gate's general refusal, after its reachability read.
    const { environmentId, gate } = gateFor()
    await expect(
      gate.requireRunningWithoutStart(environmentId, 'call', 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable', message: ON_DESKTOP.unavailable })
  })

  it('tells a desktop client a host found stopped to start it on the computer it runs on', async () => {
    const { environmentId, gate } = gateFor(false, 'distro-stopped')
    await expect(
      gate.requireRunningWithoutStart(environmentId, 'call', 'computer')
    ).rejects.toMatchObject({ message: ON_DESKTOP.stopped })
  })

  it('tells a desktop client a host being removed is off on the computer it runs on', async () => {
    const { environmentId, gate } = gateFor(true)
    await expect(
      gate.requireRunningWithoutStart(environmentId, 'call', 'computer')
    ).rejects.toMatchObject({ message: ON_DESKTOP.hidden })
  })

  it.each(['unavailable', 'stopped', 'hidden'] as const)(
    'words %s for a desktop client without naming a phone or "your computer"',
    (reach) => {
      const { message } = wslHostPhoneRefusal(reach, 'Ubuntu', 'computer')
      expect(message).toBe(ON_DESKTOP[reach])
      expect(message).not.toMatch(/phone|your computer/i)
    }
  )

  it('keeps the phone’s wording for a phone', async () => {
    const { environmentId, gate } = gateFor()
    noteWslHostIdleStop(environmentId)
    await expect(gate.requireRunningWithoutStart(environmentId, 'call')).rejects.toMatchObject({
      message:
        'The WSL host Ubuntu isn’t available from your phone right now. On your computer, click Start if it’s stopped; otherwise open one of its projects to connect it.'
    })
    expect(wslHostPhoneRefusal('hidden', 'Ubuntu').message).toBe(
      'The WSL host Ubuntu is turned off or being removed on your computer.'
    )
    expect(wslHostPhoneRefusal('stopped', 'Ubuntu').message).toBe(
      'The WSL host Ubuntu is stopped. To start it, click Start or open a new terminal in one of its projects on your computer.'
    )
  })

  it.each(['stopped', 'hidden', 'unavailable'] as const)(
    'rewords a phone’s %s refusal for a desktop client exactly as one made for it',
    (reach) => {
      const reworded = wslHostPhoneRefusal(reach, 'Ubuntu').wordedFor('computer')
      const direct = wslHostPhoneRefusal(reach, 'Ubuntu', 'computer')
      expect({ message: reworded.message, code: reworded.code }).toEqual({
        message: direct.message,
        code: direct.code
      })
    }
  )
})
