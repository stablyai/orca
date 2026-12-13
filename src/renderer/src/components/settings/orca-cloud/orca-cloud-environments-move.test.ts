import { Bot } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsNavSection } from '../navigation/settings-navigation-types'
import {
  PROJECT_ORCA_CLOUD_ANCHOR,
  hideMovedCloudEnvironments,
  pickOrcaCloudProjectRepoId,
  resolveCloudEnvironmentsTarget
} from './orca-cloud-environments-move'

const repo = (id: string, kind: Repo['kind'] = 'git'): Pick<Repo, 'id' | 'kind'> => ({ id, kind })
const linked = (...sourceRepoIds: string[]) => ({
  sourceRepoIds,
  cloudTarget: {
    kind: 'orca-cloud' as const,
    projectId: `env_${sourceRepoIds[0]}`,
    machineSize: 'standard' as const,
    secretProviderMode: 'cloud-vault' as const
  }
})
const unlinked = (...sourceRepoIds: string[]) => ({ sourceRepoIds })

describe('Cloud environments moved into projects', () => {
  const state = {
    repos: [repo('folder', 'folder'), repo('a'), repo('b'), repo('c')],
    projects: [unlinked('a'), linked('b'), linked('c')],
    activeRepoId: 'a'
  }

  it('leaves the nav only where Cloud projects are served', () => {
    const nav = (id: string): SettingsNavSection => ({
      id,
      title: id,
      description: '',
      icon: Bot,
      searchEntries: [],
      group: 'orca-cloud'
    })
    const sections = [nav('cloud-secrets'), nav('cloud-environments')]
    expect(hideMovedCloudEnvironments(sections, true).map((s) => s.id)).toEqual(['cloud-secrets'])
    // Not served (prod while the flag is off) or not known yet: the page stays.
    expect(hideMovedCloudEnvironments(sections, false)).toBe(sections)
    expect(hideMovedCloudEnvironments(sections, null)).toBe(sections)
  })

  it('picks the asked-for repo, then the active one on Orca Cloud, then the first on Orca Cloud', () => {
    expect(pickOrcaCloudProjectRepoId(state, 'c')).toBe('c')
    expect(pickOrcaCloudProjectRepoId({ ...state, activeRepoId: 'c' }, null)).toBe('c')
    // The active repo isn't on Orca Cloud: the first project that is.
    expect(pickOrcaCloudProjectRepoId(state, null)).toBe('b')
    // None on Orca Cloud: the active repo, whose page offers to turn it on; folders never.
    const none = { ...state, projects: [unlinked('a')] }
    expect(pickOrcaCloudProjectRepoId(none, null)).toBe('a')
    expect(pickOrcaCloudProjectRepoId({ ...none, activeRepoId: 'folder' }, 'folder')).toBe('a')
    expect(pickOrcaCloudProjectRepoId({ repos: [], projects: [], activeRepoId: null }, null)).toBe(
      null
    )
  })

  it("sends old links to the project's Orca Cloud page, only where projects are served", () => {
    const target = { pane: 'cloud-environments' as const, repoId: null }
    expect(resolveCloudEnvironmentsTarget(target, true, state)).toEqual({
      pane: 'repo',
      repoId: 'b',
      sectionId: PROJECT_ORCA_CLOUD_ANCHOR
    })
    expect(resolveCloudEnvironmentsTarget(target, false, state)).toBe(target)
    expect(
      resolveCloudEnvironmentsTarget(target, true, { repos: [], projects: [], activeRepoId: null })
    ).toBe(target)
    const other = { pane: 'cloud-secrets' as const, repoId: null }
    expect(resolveCloudEnvironmentsTarget(other, true, state)).toBe(other)
  })
})
