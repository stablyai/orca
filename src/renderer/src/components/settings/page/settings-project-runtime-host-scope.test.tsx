// @vitest-environment happy-dom

import type React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsRenderContext } from './settings-render-context'
import { renderProjectSettingsSections } from './settings-project-section-renderer'

const paneProps: Record<string, unknown>[] = vi.hoisted(() => [])
vi.mock('../repository/RepositoryPane', () => ({
  RepositoryPane: (props: Record<string, unknown>) => {
    paneProps.push(props)
    return null
  }
}))
vi.mock('../section-layout/SettingsSection', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('../repository/project/ProjectSettingsOverviewPane', () => ({
  ProjectSettingsOverviewPane: () => null,
  formatProjectHeaderSummary: () => ''
}))
vi.mock('../../repo/repo-icon', () => ({ RepoIconGlyph: () => null }))

afterEach(() => {
  cleanup()
  paneProps.length = 0
})

const folderRepo: Repo = {
  id: 'repo-downloads',
  path: 'C:\\Users\\me\\Downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder'
}

const linuxHostCapabilities = { wslAvailable: false, wslDistros: [], isLoading: false }
const desktopCapabilities = { wslAvailable: true, wslDistros: ['Ubuntu'], isLoading: false }

it('offers a local C:\\ folder its runtime setting while Settings is scoped to a WSL host', () => {
  const project = {
    id: 'project-downloads',
    displayName: 'Downloads',
    sourceRepoIds: [folderRepo.id]
  }
  const context = {
    model: {
      hookSettingsGroups: [],
      settingsProjectList: [
        {
          representativeRepoId: folderRepo.id,
          selectionKey: folderRepo.id,
          project,
          setups: [{ id: 'setup-local', hostId: 'local', repoId: folderRepo.id }]
        }
      ],
      settingsProjectHostSelection: {},
      settingsProjectSetupSelection: {},
      repos: [folderRepo],
      repoHooksMap: {}
    },
    navigation: { getSectionSearchEntries: () => [], projectByRepoId: new Map() },
    view: { isSectionMounted: () => true },
    // The Settings host picker is on a WSL host: its probe reports Linux; the desktop is Windows.
    terminal: {
      isWindowsTerminalHost: false,
      windowsTerminalCapabilities: linuxHostCapabilities,
      localWslSupportedPlatform: true,
      localWindowsRuntimeCapabilities: desktopCapabilities
    },
    interactions: {},
    actions: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the renderer reads only the fields stubbed above.
  render(<>{renderProjectSettingsSections(context as unknown as SettingsRenderContext)}</>)
  expect(paneProps).toHaveLength(1)
  expect(paneProps[0]).toMatchObject({
    isLocalWindowsProject: true,
    wslAvailable: true,
    wslDistros: ['Ubuntu']
  })
})
