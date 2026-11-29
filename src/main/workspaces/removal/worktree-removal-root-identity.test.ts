import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { removeLocalWorktreePath } from './local-worktree-filesystem'
import { captureAcceptedCheckoutGuard } from './worktree-removal-gitdir-identity'

let scratch: string | undefined
afterEach(async () => {
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

it('a retry refuses a restored copy whose .git keeps the accepted marker identity', async () => {
  scratch = await mkdtemp(join(tmpdir(), 'orca-root-identity-'))
  const checkout = join(scratch, 'checkout')
  await mkdir(checkout)
  await writeFile(join(checkout, '.git'), 'gitdir: /repo/.git/worktrees/checkout\n')
  const accepted = await captureAcceptedCheckoutGuard(checkout)
  expect(accepted.root).toBeDefined()

  // Same `.git` inode and payload in a new folder at the same path: the marker alone cannot tell them apart.
  const restored = join(scratch, 'restored')
  await mkdir(restored)
  await writeFile(join(restored, 'notes.txt'), 'keep me')
  await rename(join(checkout, '.git'), join(restored, '.git'))
  await rm(checkout, { recursive: true })
  await rename(restored, checkout)

  await expect(
    removeLocalWorktreePath(checkout, {}, undefined, {
      markerLast: true,
      requireMarker: true,
      expectedMarker: accepted.gitdir,
      recordedRoot: accepted.root
    })
  ).rejects.toBeInstanceOf(CheckoutIdentityRefusal)
  expect(await readFile(join(checkout, 'notes.txt'), 'utf8')).toBe('keep me')
})
