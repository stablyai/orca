import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import { seedRecordedWslMove } from '../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  clearSkillDiscoveryCaches,
  discoverSkillsOnTarget
} from '../../skills/discovery/skill-discovery-target'
import { analyzeWorkspaceSpace } from '../space-analysis/workspace-space-analysis'
import { listRepoWorktreeGraph } from './repo-worktrees'

let directory: string
let moved: Repo
let kept: Repo
let undoMove: () => void

async function createProject(id: string): Promise<Repo> {
  const path = join(directory, id)
  await mkdir(join(path, '.agents', 'skills', `${id}-skill`), { recursive: true })
  await writeFile(
    join(path, '.agents', 'skills', `${id}-skill`, 'SKILL.md'),
    `---\nname: ${id}-skill\ndescription: Example\n---\n`
  )
  execFileSync('git', ['init', '--quiet', path])
  return { id, path, displayName: id, badgeColor: '#000', addedAt: 0 }
}

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-moved-reads-')))
  moved = await createProject('moved')
  kept = await createProject('kept')
  const move = await seedRecordedWslMove({
    kind: 'repo',
    id: moved.id,
    displayName: moved.displayName,
    path: moved.path,
    distro: 'Ubuntu'
  })
  undoMove = move.cleanup
})

afterEach(async () => {
  undoMove()
  clearSkillDiscoveryCaches()
  await rm(directory, { recursive: true, force: true })
})

describe('the kept local row of a project its WSL host took over', () => {
  it('answers a Git worktree listing as unavailable, never as empty', async () => {
    await expect(listRepoWorktreeGraph(moved)).rejects.toBeInstanceOf(
      WorktreeCatalogUnavailableError
    )
    expect(await listRepoWorktreeGraph(kept)).toHaveLength(1)
  })

  it('is left out of the disk space scan', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the space scan reads only these store members.
    const store = {
      getRepos: () => [moved, kept],
      getProjects: () => [],
      getSettings: () => ({}),
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined
    } as unknown as RuntimeStore
    const analysis = await analyzeWorkspaceSpace(store)
    expect(analysis.repos.map((repo) => repo.repoId)).toEqual(['kept'])
  })

  it('is left out of skill discovery', async () => {
    const result = await discoverSkillsOnTarget(
      { kind: 'native-host', cwd: undefined, sourceKinds: ['repo'] },
      [moved, kept],
      { providerRootOverrides: {} }
    )
    const names = result.skills.map((skill) => skill.name)
    expect(names).toContain('kept-skill')
    expect(names).not.toContain('moved-skill')
  })
})
