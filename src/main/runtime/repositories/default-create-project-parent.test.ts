import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceDir } from '../../../shared/orca-profiles/constants'
import { getDefaultCreateProjectParent } from './default-create-project-parent'

const home = join('/', 'home', 'tester')
const seededWorkspaceDir = getDefaultWorkspaceDir(home)
const projectsFallback = join(home, 'orca', 'projects')

describe('getDefaultCreateProjectParent', () => {
  it('uses projectsDir over the Workspace Directory and expands ~', () => {
    const workspaceDir = join(home, 'worktrees')
    expect(
      getDefaultCreateProjectParent({ workspaceDir, projectsDir: join(home, 'dev') }, home)
    ).toBe(join(home, 'dev'))
    expect(getDefaultCreateProjectParent({ workspaceDir, projectsDir: '~/dev' }, home)).toBe(
      join(home, 'dev')
    )
  })

  it('falls back exactly as before when projectsDir is blank or relative', () => {
    for (const projectsDir of [undefined, '', '   ', 'dev/projects']) {
      expect(
        getDefaultCreateProjectParent({ workspaceDir: seededWorkspaceDir, projectsDir }, home)
      ).toBe(projectsFallback)
      expect(
        getDefaultCreateProjectParent({ workspaceDir: join(home, 'code'), projectsDir }, home)
      ).toBe(join(home, 'code'))
    }
  })
})
