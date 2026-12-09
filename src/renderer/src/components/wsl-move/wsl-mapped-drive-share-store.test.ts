import { afterEach, describe, expect, it, vi } from 'vitest'
import { refreshWslMappedDriveShare } from './wsl-mapped-drive-share-store'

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
})
