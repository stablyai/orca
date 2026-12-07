import { link, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { measureRemovalSizes } from '../cleanup/workspace-cleanup-removal-sizes'
import { measureWorkspaceReclaimableBytes } from './workspace-reclaimable-bytes'
import * as scanWorker from './workspace-space-scan-worker-client'

it('keeps measured exclusive checkout bytes when a later checkout hits the deadline', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-reclaimable-'))
  try {
    const root = join(fixture, 'checkout')
    const store = join(fixture, 'store')
    const modules = join(root, 'node_modules')
    const virtualStore = join(modules, '.pnpm')
    const packageRoot = join(root, 'package')
    const nestedModules = join(packageRoot, 'node_modules')
    const nestedVirtualStore = join(nestedModules, '.pnpm')
    const nested = join(root, 'nested')
    await mkdir(virtualStore, { recursive: true })
    await mkdir(nestedVirtualStore, { recursive: true })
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
    await writeFile(join(nestedModules, '.modules.yaml'), 'layoutVersion: 5\n')
    await writeFile(join(nestedVirtualStore, 'nested-package'), payload)
    await writeFile(join(nestedModules, 'keep-in-count'), payload)
    await writeFile(join(nested, 'file'), payload)

    const reclaimed = await Promise.all(
      [
        root,
        modules,
        join(modules, '.modules.yaml'),
        join(root, 'inside'),
        packageRoot,
        nestedModules,
        join(nestedModules, '.modules.yaml'),
        join(nestedModules, 'keep-in-count')
      ].map((path) => lstat(path, { bigint: true }))
    )
    const expected = reclaimed.reduce(
      (bytes, stats) => bytes + (stats.blocks == null ? stats.size : stats.blocks * 512n),
      0n
    )
    const removals = [
      { ref: { path: root, sizeBytes: -1 } },
      { ref: { path: root, sizeBytes: -1 } },
      {
        ref: { path: process.platform === 'win32' ? nested.toUpperCase() : nested, sizeBytes: -1 }
      },
      { ref: { path: store, sizeBytes: -1 } }
    ]
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const worker = vi
      .spyOn(scanWorker, 'measureReclaimableBytesViaWorker')
      .mockImplementation((target, budgetMs) => {
        const deadline = now + budgetMs
        if (target.path !== root) {
          now = deadline + 1
        }
        return measureWorkspaceReclaimableBytes(target, deadline)
      })
    try {
      await measureRemovalSizes(removals, new AbortController().signal)
      expect(removals.map(({ ref }) => ref.sizeBytes)).toEqual([
        Number(expected),
        Number(expected),
        undefined,
        undefined
      ])
    } finally {
      worker.mockRestore()
      clock.mockRestore()
    }
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})
