import { link, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { measureWorkspaceReclaimableBytes } from './workspace-reclaimable-bytes'

it('counts only allocated checkout bytes that removing the checkout would reclaim', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-reclaimable-'))
  try {
    const root = join(fixture, 'checkout')
    const store = join(fixture, 'store')
    const modules = join(root, 'node_modules')
    const virtualStore = join(modules, '.pnpm')
    const nested = join(root, 'nested')
    await mkdir(virtualStore, { recursive: true })
    await mkdir(store)
    await mkdir(nested)
    const payload = Buffer.alloc(32 * 1024, 1)
    await writeFile(join(store, 'shared'), payload)
    await link(join(store, 'shared'), join(root, 'external-hardlink'))
    await symlink(
      store,
      join(root, 'external-directory'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeFile(join(root, 'inside'), payload)
    await link(join(root, 'inside'), join(root, 'internal-hardlink'))
    await writeFile(join(modules, '.modules.yaml'), 'layoutVersion: 5\n')
    await writeFile(join(virtualStore, 'package'), payload)
    await writeFile(join(nested, 'file'), payload)

    const reclaimed = await Promise.all(
      [root, modules, join(modules, '.modules.yaml'), join(root, 'inside')].map((path) =>
        lstat(path, { bigint: true })
      )
    )
    const expected = reclaimed.reduce(
      (bytes, stats) => bytes + (stats.blocks == null ? stats.size : stats.blocks * 512n),
      0n
    )
    const excludePaths = [process.platform === 'win32' ? nested.toUpperCase() : nested]
    expect(
      await measureWorkspaceReclaimableBytes(
        { path: root, excludePaths },
        performance.now() + 5_000
      )
    ).toBe(Number(expected))
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})
