import { describe, expect, it, vi } from 'vitest'
import { classifyWslBridgeExit, type ReadRunningWslDistros } from './daemon-wsl-bridge-exit'
import { WslBridgeBootIdentity } from './daemon-wsl-bridge-boot-identity'
import type { WslRunningDistrosRead } from '../../../wsl/discovery/wsl-background-distro-gate'

const DISTRO = 'Ubuntu'
const RUNNING: WslRunningDistrosRead = { status: 'confirmed', distros: [DISTRO] }
const STOPPED: WslRunningDistrosRead = { status: 'confirmed', distros: [] }
const UNAVAILABLE: WslRunningDistrosRead = { status: 'unavailable' }

function listSequence(...reads: WslRunningDistrosRead[]) {
  let index = 0
  return vi.fn<ReadRunningWslDistros>(async () => reads[Math.min(index++, reads.length - 1)])
}

/** A bridge pane spawned on boot `spawnBootId`; the distro now reports `currentBootId`. */
async function spawnedPane(spawnBootId: string, currentBootId: string) {
  let bootId = spawnBootId
  const readBootId = vi.fn(async () => bootId)
  const identity = new WslBridgeBootIdentity({ isRunning: async () => true, readBootId })
  identity.noteSpawn('session-1', DISTRO, 'incarnation-1')
  await vi.waitFor(() => expect(readBootId).toHaveBeenCalledTimes(1))
  bootId = currentBootId
  readBootId.mockClear()
  identity.noteExit(DISTRO)
  return { identity, readBootId }
}

describe('classifyWslBridgeExit', () => {
  it('never execs for a boot id while a terminating distro is still listed', async () => {
    const { identity, readBootId } = await spawnedPane('boot-a', 'boot-b')
    const readRunning = listSequence(RUNNING, RUNNING)

    const verdict = await classifyWslBridgeExit(
      DISTRO,
      performance.now(),
      readRunning,
      () => identity.rebootedSinceSpawn('session-1', DISTRO),
      { relistMs: 5, wokenSince: () => false }
    )

    expect(readBootId).not.toHaveBeenCalled()
    expect(readRunning).toHaveBeenCalledTimes(2)
    expect(verdict).toBe('running')
  })

  it('reads the boot id once a user-initiated respawn woke the distro', async () => {
    const { identity, readBootId } = await spawnedPane('boot-a', 'boot-b')
    let woken = false
    const bootIdReadsWhileWoken: boolean[] = []
    readBootId.mockImplementation(async () => {
      bootIdReadsWhileWoken.push(woken)
      return 'boot-b'
    })
    // The user opens a WSL terminal in the distro after the first list still named it.
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => {
      if (readRunning.mock.calls.length > 1) {
        woken = true
      }
      return RUNNING
    })

    const verdict = await classifyWslBridgeExit(
      DISTRO,
      performance.now(),
      readRunning,
      () => identity.rebootedSinceSpawn('session-1', DISTRO),
      { relistMs: 5, wokenSince: () => woken }
    )

    expect(verdict).toBe('rebooted')
    expect(bootIdReadsWhileWoken).toEqual([true])
  })

  it.each([
    ['lost', STOPPED],
    ['running', RUNNING],
    ['unavailable', UNAVAILABLE]
  ] as const)('maps a still-unresolved exit to %s from the second list', async (expected, read) => {
    const rebootedSinceSpawn = vi.fn(async () => true)
    const readRunning = listSequence(RUNNING, read)

    const verdict = await classifyWslBridgeExit(
      DISTRO,
      performance.now(),
      readRunning,
      rebootedSinceSpawn,
      { relistMs: 5, wokenSince: () => false }
    )

    expect(verdict).toBe(expected)
    expect(rebootedSinceSpawn).not.toHaveBeenCalled()
  })
})
