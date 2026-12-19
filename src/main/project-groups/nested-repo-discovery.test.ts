import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { scanNestedRepos } from './nested-repo-discovery'

it('includes repositories at the scan depth limit but not their deeper peers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-nested-repos-'))
  try {
    const apps = join(root, 'team', 'apps')
    await mkdir(join(apps, 'web', '.git'), { recursive: true })
    await mkdir(join(apps, 'examples', 'demo', '.git'), { recursive: true })

    const scan = await scanNestedRepos({ path: root, options: { maxDepth: 3 } })

    expect(scan.repos).toEqual([{ path: join(apps, 'web'), displayName: 'web', depth: 3 }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
