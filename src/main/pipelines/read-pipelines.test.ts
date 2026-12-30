import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, mkdir, realpath, writeFile, rename, rm, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readPipelineCatalog } from './read-pipelines'
import { readContainedPipeline } from './read-contained-pipeline'

const race = vi.hoisted(
  (): {
    replace?: () => Promise<void>
    replaceDirectory?: () => Promise<void>
    zeroInode: boolean
  } => ({
    replace: undefined,
    replaceDirectory: undefined,
    zeroInode: false
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const inode = <T extends { ino: number | bigint } | undefined>(stats: T): T => {
    if (stats && race.zeroInode) {
      Object.defineProperty(stats, 'ino', { value: typeof stats.ino === 'bigint' ? 0n : 0 })
    }
    return stats
  }
  return {
    ...real,
    opendir: async (...args: Parameters<typeof real.opendir>) => {
      const replaceDirectory = race.replaceDirectory
      race.replaceDirectory = undefined
      await replaceDirectory?.()
      return real.opendir(...args)
    },
    lstat: async (...args: Parameters<typeof real.lstat>) => inode(await real.lstat(...args)),
    open: async (...args: Parameters<typeof real.open>) => {
      if (String(args[0]).endsWith('demo.yaml') && race.replace) {
        const replace = race.replace
        race.replace = undefined
        await replace()
      }
      const handle = await real.open(...args)
      if (race.zeroInode) {
        const stat = handle.stat.bind(handle)
        vi.spyOn(handle, 'stat').mockImplementation(async (options) => inode(await stat(options)))
      }
      return handle
    }
  }
})

it.each([false, true])(
  'binds file reads to the inspected snapshot (zero inode: %s)',
  async (zeroInode) => {
    race.zeroInode = zeroInode
    const root = await mkdtemp(join(tmpdir(), 'orca-pipeline-identity-'))
    try {
      const directory = join(root, '.orca', 'pipelines')
      await mkdir(directory, { recursive: true })
      const file = join(directory, 'demo.yaml')
      const outside = join(root, 'outside.yaml')
      const definition =
        'version: 1\nid: demo\nname: Internal\nstages:\n  - id: wait\n    type: gate\n    needs: []\n    auto: []\n    manual: {when: always}\n'
      await writeFile(file, definition)
      await writeFile(outside, definition.replace('Internal', 'External'))
      await utimes(file, 100, 100)
      await utimes(outside, 200, 200)
      const repo = {
        id: 'fixture',
        path: root,
        displayName: 'Fixture',
        kind: 'folder' as const,
        badgeColor: '#737373',
        addedAt: 0
      }
      expect((await readPipelineCatalog(repo, [])).pipelines[0]?.validation.valid).toBe(true)
      race.replace = async () => {
        await rename(file, join(directory, 'previous.yaml'))
        await rename(outside, file)
      }
      const catalog = await readPipelineCatalog(repo, [])
      expect(catalog.pipelines[0]?.validation).toEqual({
        valid: false,
        diagnostics: [{ path: '$', message: 'Pipeline file changed during discovery' }]
      })
    } finally {
      race.replace = undefined
      race.zeroInode = false
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('refuses names listed from a directory swapped in after the containment check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-pipeline-swap-'))
  try {
    const checkout = join(root, 'checkout')
    const directory = join(checkout, '.orca', 'pipelines')
    const outside = join(root, 'outside')
    await mkdir(directory, { recursive: true })
    await mkdir(outside)
    await writeFile(join(outside, 'secret.yaml'), '')
    race.replaceDirectory = async () => {
      await rename(directory, join(root, 'previous'))
      await symlink(outside, directory, 'junction')
    }
    await expect(
      readPipelineCatalog(
        {
          id: 'fixture',
          path: checkout,
          displayName: 'Fixture',
          kind: 'folder',
          badgeColor: '#737373',
          addedAt: 0
        },
        []
      )
    ).rejects.toThrow('Pipeline directory changed during discovery')
  } finally {
    race.replaceDirectory = undefined
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects invalid UTF-8 instead of hashing replacement characters', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-pipeline-encoding-')))
  try {
    const directory = join(root, '.orca', 'pipelines')
    await mkdir(directory, { recursive: true })
    const file = join(directory, 'invalid.yaml')
    await writeFile(file, Buffer.from([0x23, 0xff, 0x0a]))
    await expect(
      readContainedPipeline(file, root, directory, 'invalid.yaml')
    ).rejects.toBeInstanceOf(TypeError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
