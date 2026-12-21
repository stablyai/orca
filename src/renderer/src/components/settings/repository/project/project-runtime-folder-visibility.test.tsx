// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project } from '../../../../../../shared/project/project-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { resolveProjectExecutionRuntime } from '../../../../../../shared/execution-host/project-execution-runtime'
import { showsProjectRuntimeSetting } from '../runtime/project-runtime-setting-visibility'
import { ProjectSettingsHub } from './ProjectSettingsHub'
import { ProjectSettingsSubpageView } from './ProjectSettingsSubpageView'

vi.mock('../../../wsl-move/wsl-move-entry', () => ({ useWslMoveTargetForRepo: () => null }))
vi.mock('../../../../runtime/hosts/wsl/use-wsl-hosts-enabled', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWslHostsAcceptNewWork: () => false
}))

afterEach(cleanup)

const folderRepo = (path: string, extra: Partial<Repo> = {}): Repo => ({
  id: 'repo-downloads',
  path,
  displayName: 'Downloads',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder',
  ...extra
})

const project: Project = {
  id: 'project-downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  kind: 'folder',
  sourceRepoIds: ['repo-downloads'],
  createdAt: 0,
  updatedAt: 0
}

const wslDefaultSettings = () => ({
  ...getDefaultSettings('/tmp/fixture-home'),
  localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' }
})

describe('project runtime setting for a Windows-drive folder (WSL default)', () => {
  it('offers Hosts & runtime for a local C:\\ folder project', () => {
    const repo = folderRepo('C:\\Users\\me\\Downloads')
    render(
      <ProjectSettingsHub
        repo={repo}
        project={project}
        yamlHooks={null}
        hooksSupported={false}
        isLocalWindowsProject={showsProjectRuntimeSetting(repo, true)}
        onOpenSubpage={() => {}}
        removeSection={null}
      />
    )
    expect(screen.getByText('Hosts & runtime')).toBeTruthy()
  })

  it('choosing Windows pins the folder project to the Windows host', () => {
    const repo = folderRepo('C:\\Users\\me\\Downloads')
    const settings = wslDefaultSettings()
    const updateProject = vi.fn()
    render(
      <ProjectSettingsSubpageView
        subpage="hosts"
        repo={repo}
        project={project}
        yamlHooks={null}
        selectedHostId="local"
        settings={settings}
        repoOwnerSettings={settings}
        isLocalWindowsProject={showsProjectRuntimeSetting(repo, true)}
        wslAvailable
        wslDistros={['Ubuntu']}
        wslCapabilitiesLoading={false}
        runtimeSessionSummary={{ liveTerminalCount: 0, activeTaskCount: 0 }}
        projectRuntimeEntries={[]}
        sidebarVisibilityEntry={{ title: '', description: '', keywords: [] }}
        hooksSection={null}
        updateSelectedRepo={() => {}}
        updateProject={updateProject}
        refreshRepoWorktrees={() => {}}
        onBack={() => {}}
      />
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Windows' }))
    expect(updateProject).toHaveBeenCalledWith('project-downloads', {
      localWindowsRuntimePreference: { kind: 'windows-host' }
    })
    const [, updates] = updateProject.mock.calls[0]
    expect(
      resolveProjectExecutionRuntime({
        appPlatform: 'win32',
        projectId: project.id,
        projectRuntimePreference: updates.localWindowsRuntimePreference,
        globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault,
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })
    ).toMatchObject({ status: 'resolved', runtime: { kind: 'windows-host' } })
  })

  it('offers it for a folder on a non-WSL network share', () => {
    expect(showsProjectRuntimeSetting(folderRepo('\\\\nas\\share\\x'), true)).toBe(true)
    expect(showsProjectRuntimeSetting(folderRepo('\\\\wsl$\\Ubuntu\\home\\me'), true)).toBe(false)
  })

  it('hides the setting for WSL-share, WSL host, SSH, and non-Windows projects', () => {
    expect(
      showsProjectRuntimeSetting(folderRepo('\\\\wsl.localhost\\Ubuntu\\home\\me'), true)
    ).toBe(false)
    expect(
      showsProjectRuntimeSetting(
        folderRepo('/home/me/app', { executionHostId: 'runtime:wsl-ubuntu' }),
        true
      )
    ).toBe(false)
    expect(
      showsProjectRuntimeSetting(folderRepo('C:\\src', { connectionId: 'ssh-berlin' }), true)
    ).toBe(false)
    expect(showsProjectRuntimeSetting(folderRepo('C:\\Users\\me\\Downloads'), false)).toBe(false)
    expect(showsProjectRuntimeSetting(folderRepo('/Users/me/Downloads'), false)).toBe(false)
  })
})
