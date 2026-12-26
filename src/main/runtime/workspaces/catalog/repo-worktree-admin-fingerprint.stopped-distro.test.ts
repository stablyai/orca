import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as WslGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { readRepoWorktreeAdminFingerprint } from './repo-worktree-admin-fingerprint'

const distro = vi.hoisted(() => ({ running: false }))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  blockedWslDistroForPath: async () =>
    distro.running ? null : { distro: 'Ubuntu', state: 'stopped' }
}))

vi.mock('../../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false,
  readWslDistroRegistrationsShared: async () => null
}))
vi.mock('../../../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))

const root = mkdtempSync(join(tmpdir(), 'orca-stopped-fingerprint-'))
afterEach(() => {
  vi.unstubAllGlobals()
  lastKnownWslMappedDrives.clear()
  rmSync(root, { recursive: true, force: true })
})

function linkCheckout(checkout: string): void {
  const admin = join(root, 'repo/.git/worktrees/checkout')
  mkdirSync(admin, { recursive: true })
  writeFileSync(join(root, 'repo/.git/HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/topic\n')
  writeFileSync(join(admin, 'gitdir'), `${checkout}/.git\n`)
}

it('does not look into a stopped distro, and changes once it runs', async () => {
  const checkout = join(root, 'checkout')
  mkdirSync(checkout)
  linkCheckout(checkout)

  const stopped = await readRepoWorktreeAdminFingerprint(join(root, 'repo'))
  expect(stopped).not.toBeNull()
  rmSync(checkout, { recursive: true })
  expect(await readRepoWorktreeAdminFingerprint(join(root, 'repo'))).toBe(stopped)

  distro.running = true
  expect(await readRepoWorktreeAdminFingerprint(join(root, 'repo'))).not.toBe(stopped)
})

it('does not look at a drive until Windows names it, and changes then', async () => {
  distro.running = true
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  linkCheckout('X:/worktrees/topic')
  const unnamed = await readRepoWorktreeAdminFingerprint(join(root, 'repo'))
  expect(unnamed).not.toBeNull()
  lastKnownWslMappedDrives.set('X', { share: null, at: 0, lookup: 'read' })
  expect(await readRepoWorktreeAdminFingerprint(join(root, 'repo'))).not.toBe(unnamed)
})
