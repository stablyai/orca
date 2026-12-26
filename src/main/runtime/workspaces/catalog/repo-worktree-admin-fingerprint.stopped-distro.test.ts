import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as WslGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import { readRepoWorktreeAdminFingerprint } from './repo-worktree-admin-fingerprint'

const distro = vi.hoisted(() => ({ running: false }))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  blockedWslDistroForPath: async () =>
    distro.running ? null : { distro: 'Ubuntu', state: 'stopped' }
}))

const root = mkdtempSync(join(tmpdir(), 'orca-stopped-fingerprint-'))
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('does not look into a stopped distro, and changes once it runs', async () => {
  const checkout = join(root, 'checkout')
  const admin = join(root, 'repo/.git/worktrees/checkout')
  mkdirSync(admin, { recursive: true })
  mkdirSync(checkout)
  writeFileSync(join(root, 'repo/.git/HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/topic\n')
  writeFileSync(join(admin, 'gitdir'), `${checkout}/.git\n`)

  const stopped = await readRepoWorktreeAdminFingerprint(join(root, 'repo'))
  expect(stopped).not.toBeNull()
  rmSync(checkout, { recursive: true })
  expect(await readRepoWorktreeAdminFingerprint(join(root, 'repo'))).toBe(stopped)

  distro.running = true
  expect(await readRepoWorktreeAdminFingerprint(join(root, 'repo'))).not.toBe(stopped)
})
