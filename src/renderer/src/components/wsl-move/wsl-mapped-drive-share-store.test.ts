import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  refreshWslMappedDriveShare,
  refreshWslMappedDriveShares
} from './wsl-mapped-drive-share-store'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the move menu drive answers', () => {
  it('asks main for saved answers only, never a read of the drive', async () => {
    const mappedDrives = vi.fn(async () => [
      { letter: 'L', share: '\\\\wsl.localhost\\orca-qa-own' }
    ])
    const resolveMappedDrivePath = vi.fn(async () => null)
    vi.stubGlobal('window', {
      api: { wslDriveProject: { mappedDrives }, wsl: { resolveMappedDrivePath } }
    })
    refreshWslMappedDriveShare('L', 0)
    await vi.waitFor(() => expect(mappedDrives).toHaveBeenCalledWith(['L']))
    expect(resolveMappedDrivePath).not.toHaveBeenCalled()
  })

  it('settles a letter whose reply is malformed, without an unhandled rejection', async () => {
    const mappedDrives = vi.fn(async () => undefined)
    vi.stubGlobal('window', { api: { wslDriveProject: { mappedDrives } } })
    refreshWslMappedDriveShare('M', 0)
    await vi.waitFor(() => expect(mappedDrives).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Settled: a refresh within the minute asks nothing more.
    refreshWslMappedDriveShare('M')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mappedDrives).toHaveBeenCalledTimes(1)
  })

  it('leaves C: out of a batch, as no share maps it', async () => {
    const mappedDrives = vi.fn(async () => [])
    vi.stubGlobal('window', { api: { wslDriveProject: { mappedDrives } } })
    refreshWslMappedDriveShares(['C', 'Q', 'R'])
    await vi.waitFor(() => expect(mappedDrives).toHaveBeenCalledTimes(1))
    expect(mappedDrives).toHaveBeenCalledWith(['Q', 'R'])
  })
})
