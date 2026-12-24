import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readOwnerCheckoutPath } from './checkout-dir-from-files'

let root: string | undefined
afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'proves a submodule checkout reached through a symlink owns its relative gitdir',
  async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-checkout-dir-')))
    const gitDir = join(root, 'parent', '.git', 'modules', 'sub')
    const checkout = join(root, 'parent', 'sub')
    await mkdir(gitDir, { recursive: true })
    await mkdir(checkout, { recursive: true })
    await writeFile(join(checkout, '.git'), 'gitdir: ../.git/modules/sub\n')
    const alias = join(root, 'alias')
    await symlink(checkout, alias)

    await expect(readOwnerCheckoutPath(alias, gitDir, gitDir, (path) => path)).resolves.toBe(alias)
  }
)
