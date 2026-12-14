// An offline bridge refusal never starts the "tell me when the distro runs" wait (and its
// `wsl --list --running` poll): nothing it refused comes back when the distro starts.
import { describe, expect, it, vi } from 'vitest'

const wait = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./wsl-renderer-reask-deferrals', () => ({
  broadcastWhenRegisteredWslDistroRuns: wait,
  broadcastWhenWslDistroRunning: vi.fn(),
  PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL: 'x'
}))

const { broadcastWhenRefusedWslDistroRuns } = await import('./preflight-wsl-refusal-retry')
const { WslBridgeOfflineError, WslDistroStoppedError } =
  await import('../../wsl/filesystem/wsl-unc-access-gate')

describe('a refused read that waits for its distro', () => {
  it('waits for a stopped distro (the control)', async () => {
    await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('Ubuntu'), { key: 'fs-read' })
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('never waits on an offline bridge refusal', async () => {
    wait.mockClear()
    await broadcastWhenRefusedWslDistroRuns(new WslBridgeOfflineError('Ubuntu'), {
      key: 'git-status'
    })
    expect(wait).not.toHaveBeenCalled()
  })
})
