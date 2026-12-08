import { mkdtemp, mkdir, readlink, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mergeDirectoryIntoLink } from './merged-directory-link'

it('preserves a user-owned history link whose target is temporarily absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-history-link-'))
  try {
    const source = join(root, 'profile', 'projects')
    const target = join(root, 'offline-volume', 'history')
    await mkdir(join(root, 'profile'))
    await symlink(target, source, process.platform === 'win32' ? 'junction' : 'dir')
    const originalLink = await readlink(source)
    const outcome = await mergeDirectoryIntoLink({
      source,
      destination: join(root, 'shared', 'projects'),
      platform: process.platform,
      onWarning: (error) => {
        throw error
      }
    })
    expect(outcome).toBe('user-owned')
    expect(await readlink(source)).toBe(originalLink)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
