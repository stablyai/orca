import { describe, expect, it, vi } from 'vitest'
import { addWslHostWindowsDriveFolder } from './wsl-host-windows-drive-folder'

function run(serves: boolean | null) {
  const addRepoPath = vi.fn(async () => null)
  const onUpdateRequired = vi.fn()
  const result = addWslHostWindowsDriveFolder(
    { environmentId: 'env-1', distro: 'Ubuntu', linuxPath: '/mnt/c/src/app', displayName: 'app' },
    { servesWindowsDriveFolders: () => serves, addRepoPath, onUpdateRequired }
  )
  return { result, addRepoPath, onUpdateRequired }
}

describe('addWslHostWindowsDriveFolder', () => {
  it('never asks a host known to lack the capability', async () => {
    const { result, addRepoPath, onUpdateRequired } = run(false)
    await expect(result).resolves.toBeNull()
    expect(addRepoPath).not.toHaveBeenCalled()
    expect(onUpdateRequired).toHaveBeenCalledWith('Ubuntu')
  })

  it.each([true, null])(
    'adds an explicit Windows-drive folder on the host (capability %s)',
    async (serves) => {
      const { result, addRepoPath, onUpdateRequired } = run(serves)
      await result
      expect(onUpdateRequired).not.toHaveBeenCalled()
      expect(addRepoPath).toHaveBeenCalledWith('/mnt/c/src/app', 'folder', {
        runtimeEnvironmentId: 'env-1',
        allowWindowsDrive: true,
        displayName: 'app'
      })
    }
  )
})
