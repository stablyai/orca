import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { distroKeptStopped } from './worktree-stopped-distro'

vi.mock('../../../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))
vi.mock('../../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false,
  readWslDistroRegistrationsShared: async () => null
}))

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  lastKnownWslMappedDrives.clear()
})

it('does not look at a drive that may lead into a distro until Windows names it', async () => {
  expect(await distroKeptStopped('X:/worktrees/topic')).toBe(true)
  lastKnownWslMappedDrives.set('X', { share: null, at: Date.now(), lookup: 'read' })
  expect(await distroKeptStopped('X:/worktrees/topic')).toBeNull()
})
