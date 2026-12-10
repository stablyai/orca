import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/protocol-version'

const host = vi.hoisted(() => {
  const state: { status?: { capabilities: string[] } } = {}
  return state
})
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => (host.status ? { status: host.status } : undefined)
}))

import {
  addWslHostWindowsDriveFolder,
  wslHostServesWindowsDriveFolders
} from './wsl-host-windows-drive-folder'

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

describe('wslHostServesWindowsDriveFolders', () => {
  it('reads a host running this build as serving the folder', () => {
    host.status = { capabilities: [...RUNTIME_CAPABILITIES] }
    expect(wslHostServesWindowsDriveFolders('env-1')).toBe(true)
  })

  it('reads an older host as not serving it, and an unseen one as unknown', () => {
    host.status = { capabilities: ['runtime.status.compat.v1'] }
    expect(wslHostServesWindowsDriveFolders('env-1')).toBe(false)
    host.status = undefined
    expect(wslHostServesWindowsDriveFolders('env-1')).toBeNull()
  })
})
