import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { projectHostSetupProjectionFromRepos } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import {
  buildSettingsProjectList,
  getSettingsEntryHostSelection,
  getSettingsProjectHostRepo
} from './settings-project-list'
import {
  getSettingsCheckoutHostGroupKey,
  getSettingsCheckoutsSearchEntry,
  getSettingsProjectNameSuffixes,
  groupSettingsCheckoutsByHost
} from './settings-checkout-list'
import { matchesSettingsSearch } from '../search/settings-search'
import { buildSettingsNavigationMetadata } from './useSettingsNavigationMetadata'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'

const upstream = { owner: 'example', repo: 'orca' }
const local: Repo = {
  id: 'orca',
  path: '/code/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 0,
  upstream
}
const clone = { ...local, id: 'orca-2', path: 'C:/Code/orca-2' }
const ssh = { ...local, id: 'remote', path: '/home/dev/orca', connectionId: 'devbox' }
const server: Repo = {
  ...local,
  id: 'server',
  path: '/srv/orca',
  executionHostId: 'runtime:server'
}
const other = {
  ...local,
  id: 'other',
  path: '/other/orca',
  upstream: { ...upstream, repo: 'other' }
}
const folder = {
  ...local,
  id: 'notes',
  path: '/code/notes',
  displayName: 'notes',
  kind: 'folder' as const
}
const repos = [folder, local, clone, ssh, server, other]

describe('Settings project grouping', () => {
  it('keeps every registered checkout in its host and reuses a previous split selection', () => {
    const projection = projectHostSetupProjectionFromRepos(repos)
    const [notes, project, unrelated] = buildSettingsProjectList(repos, {
      projects: projection.projects,
      projectHostSetups: projection.setups.map((setup) =>
        setup.repoId === clone.id ? { ...setup, id: 'catalog-orca-2' } : setup
      )
    })
    expect(project.selectionKey).toBe('github:example/orca')
    expect(
      groupSettingsCheckoutsByHost(project.setups).map((group) =>
        group.map((setup) => setup.repoId)
      )
    ).toEqual([['orca', 'orca-2'], ['remote'], ['server']])
    expect(project.project.displayName).toBe('orca')
    expect(notes.setups.map((setup) => setup.repoId)).toEqual(['notes'])
    expect(unrelated.setups.map((setup) => setup.repoId)).toEqual(['other'])
    const previousKey = 'github:example/orca::setup:orca-2'
    const selected = getSettingsEntryHostSelection(
      project,
      { [previousKey]: 'local' },
      { [previousKey]: 'orca-2' }
    )
    expect(selected).toEqual({ hostId: 'local', setupId: 'catalog-orca-2' })
    expect(getSettingsProjectHostRepo(project, repos, selected.hostId, selected.setupId)).toBe(
      clone
    )
  })

  it('disambiguates repeated project names by host and folder', () => {
    const { setups } = projectHostSetupProjectionFromRepos([local, clone, ssh, folder])
    expect(
      Object.fromEntries(
        getSettingsProjectNameSuffixes(
          setups.map((setup) => ({
            id: setup.repoId,
            title: 'orca',
            setup,
            host: setup.hostId === 'local' ? 'Local Linux' : 'devbox'
          }))
        )
      )
    ).toEqual({
      orca: '/code/orca',
      'orca-2': 'orca-2',
      remote: 'devbox',
      notes: 'notes'
    })

    const repeatedFolders = setups.slice(0, 2).flatMap((setup) =>
      ['Local Linux', 'devbox'].map((host) => ({
        id: `${host}:${setup.repoId}`,
        title: 'Atlas',
        setup,
        host
      }))
    )
    expect(new Set(getSettingsProjectNameSuffixes(repeatedFolders).values()).size).toBe(4)
  })

  it('indexes SSH and host labels for search and keys groups by host identity', () => {
    const { setups } = projectHostSetupProjectionFromRepos([local, clone, ssh, server])
    const [localSetup, cloneSetup, sshSetup, serverSetup] = setups

    expect(getSettingsCheckoutHostGroupKey(localSetup)).toBe(
      getSettingsCheckoutHostGroupKey(cloneSetup)
    )
    expect(getSettingsCheckoutHostGroupKey(localSetup)).not.toBe(
      getSettingsCheckoutHostGroupKey(sshSetup)
    )

    const sshEntry = getSettingsCheckoutsSearchEntry([localSetup, sshSetup], translate, [
      'Local Mac',
      'Staging Box'
    ])
    expect(matchesSettingsSearch('ssh', [sshEntry])).toBe(true)
    expect(matchesSettingsSearch('devbox', [sshEntry])).toBe(true)
    expect(matchesSettingsSearch('staging box', [sshEntry])).toBe(true)

    const localOnlyEntry = getSettingsCheckoutsSearchEntry([localSetup], translate, ['Local Mac'])
    expect(matchesSettingsSearch('ssh', [localOnlyEntry])).toBe(false)
    expect(matchesSettingsSearch('local mac', [localOnlyEntry])).toBe(true)

    const serverEntry = getSettingsCheckoutsSearchEntry([serverSetup], translate)
    expect(matchesSettingsSearch('remote', [serverEntry])).toBe(true)

    const previousLabels = useAppStore.getState().sshTargetLabels
    useAppStore.setState({ sshTargetLabels: new Map([['devbox', 'Staging Box']]) })
    try {
      const sections = buildSettingsNavigationMetadata(
        { isMac: true, isWindows: false, isWebClient: false, repos: [local, ssh] },
        translate
      )
      const projectSection = sections.find((section) => section.id === 'repo-orca')
      expect(projectSection).toBeTruthy()
      expect(matchesSettingsSearch('staging box', projectSection?.searchEntries ?? [])).toBe(true)
      expect(matchesSettingsSearch('ssh', projectSection?.searchEntries ?? [])).toBe(true)
    } finally {
      useAppStore.setState({ sshTargetLabels: previousLabels })
    }
  })
})
