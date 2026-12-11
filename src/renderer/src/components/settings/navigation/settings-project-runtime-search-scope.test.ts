import { expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'
import { buildProjectSettingsSections } from './settings-navigation-remote-sections'

const folderRepo: Repo = {
  id: 'repo-downloads',
  path: 'C:\\Users\\me\\Downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder'
}

it('indexes a local C:\\ folder runtime setting while Settings is scoped to a WSL host', () => {
  // The Settings host picker is on a WSL host: its probe reports Linux; the desktop is Windows.
  const options: Pick<
    SettingsNavigationBuildOptions,
    'isLocalWindowsHost' | 'isWindowsTerminalHost' | 'repos'
  > = {
    isLocalWindowsHost: true,
    isWindowsTerminalHost: false,
    repos: [folderRepo]
  }
  const sections = buildProjectSettingsSections(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: project sections read only the fields set above.
    options as SettingsNavigationBuildOptions,
    new Map([[folderRepo.id, folderRepo]])
  )
  const section = sections.find((entry) => entry.id === `repo-${folderRepo.id}`)
  expect(section?.searchEntries.map((entry) => entry.title)).toContain('Project runtime')
})
