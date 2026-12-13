import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readPipelineCatalog } from './read-pipelines'

const race = vi.hoisted(() => ({ replace: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      if (String(args[0]).endsWith('demo.yaml') && race.replace) {
        const replace = race.replace
        race.replace = undefined
        await replace()
      }
      return real.open(...args)
    }
  }
})

it('refuses a different file swapped in after containment validation and before open', async () => {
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
    await rm(root, { recursive: true, force: true })
  }
})
