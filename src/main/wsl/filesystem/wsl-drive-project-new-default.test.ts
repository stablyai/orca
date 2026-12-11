import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import {
  applyNewWindowsDriveProjectDefault,
  newWindowsDriveProjectRuntimePreference,
  withoutWslRuntimeRetiredNotices,
  wslHostsTakeNewWork
} from './wsl-drive-project-new-default'
import { setWslHostService } from '../host-lifecycle/wsl-host-service-instance'

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const GIT_REPO = { path: 'C:\\code\\app', kind: 'git' as const }
const FOLDER = { path: 'D:\\notes', kind: 'folder' as const }
const NOT_MAPPED = (): string | null => null

function preferenceFor(
  repo: { path: string; kind: 'git' | 'folder'; connectionId?: string | null },
  globalWindowsRuntimeDefault: unknown,
  links: string[] | null = [],
  mappedDriveDistro: (path: string) => string | null = NOT_MAPPED
) {
  return newWindowsDriveProjectRuntimePreference({
    platform: 'win32',
    repo,
    globalWindowsRuntimeDefault,
    readWorktreeLinks: () => links,
    mappedDriveDistro
  })
}

type ProjectRow = Pick<Project, 'sourceRepoIds' | 'localWindowsRuntimePreference'>
type NoticeSettings = Pick<
  GlobalSettings,
  'localWindowsRuntimeDefault' | 'experimentalWslHosts' | 'wslRuntimeRetiredNoticeRepoIds'
>

function apply(project: ProjectRow, settings: NoticeSettings, hostsTakeNewWork = true) {
  return applyNewWindowsDriveProjectDefault(
    { projects: [project], settings },
    { id: 'r1', ...GIT_REPO },
    {
      platform: 'win32',
      readWorktreeLinks: () => [],
      mappedDriveDistro: NOT_MAPPED,
      wslHostsTakeNewWork: () => hostsTakeNewWork
    }
  )
}

describe('new Windows-drive projects under a WSL default', () => {
  it('pins a new drive Git repo to Windows instead of creating a WSL-runtime project', () => {
    expect(preferenceFor(GIT_REPO, UBUNTU)).toEqual({ kind: 'windows-host' })
    expect(preferenceFor(GIT_REPO, UBUNTU, ['C:/code/app-wt/.git'])).toEqual({
      kind: 'windows-host'
    })
  })

  it('pins a new drive folder to Windows too', () => {
    expect(preferenceFor(FOLDER, UBUNTU)).toEqual({ kind: 'windows-host' })
  })

  it('pins even when the WSL default has no distro yet', () => {
    expect(preferenceFor(GIT_REPO, { kind: 'wsl', distro: null })).toEqual({
      kind: 'windows-host'
    })
  })

  it('leaves a drive mapped into a distro alone: its files are in WSL', () => {
    expect(
      preferenceFor({ path: 'W:\\app', kind: 'git' }, UBUNTU, [], (path) =>
        path.startsWith('W:') ? 'Ubuntu' : null
      )
    ).toBeNull()
  })

  it('leaves a repo whose worktrees WSL Git made (or that cannot be read) on the default', () => {
    expect(preferenceFor(GIT_REPO, UBUNTU, ['/home/me/app-wt/.git'])).toBeNull()
    expect(preferenceFor(GIT_REPO, UBUNTU, null)).toBeNull()
  })

  it('writes nothing under a Windows default, off Windows, or for remote and non-drive repos', () => {
    expect(preferenceFor(GIT_REPO, { kind: 'windows-host' })).toBeNull()
    expect(preferenceFor({ ...GIT_REPO, connectionId: 'ssh-1' }, UBUNTU)).toBeNull()
    expect(
      preferenceFor({ path: '\\\\wsl.localhost\\Ubuntu\\app', kind: 'git' }, UBUNTU)
    ).toBeNull()
    expect(
      newWindowsDriveProjectRuntimePreference({
        platform: 'darwin',
        repo: GIT_REPO,
        globalWindowsRuntimeDefault: UBUNTU,
        readWorktreeLinks: () => [],
        mappedDriveDistro: NOT_MAPPED
      })
    ).toBeNull()
  })

  it('pins and queues the one-time notice, and never writes over a choice', () => {
    const project: ProjectRow = { sourceRepoIds: ['r1'] }
    const settings: NoticeSettings = { localWindowsRuntimeDefault: UBUNTU }
    expect(apply(project, settings)).toEqual({ wslRuntimeRetiredNoticeRepoIds: ['r1'] })
    expect(project.localWindowsRuntimePreference).toEqual({ kind: 'windows-host' })
    expect(settings.wslRuntimeRetiredNoticeRepoIds).toEqual(['r1'])

    const chosen: ProjectRow = { sourceRepoIds: ['r1'], localWindowsRuntimePreference: UBUNTU }
    expect(apply(chosen, { localWindowsRuntimeDefault: UBUNTU })).toBeNull()
    expect(chosen.localWindowsRuntimePreference).toEqual(UBUNTU)
  })

  it('with WSL hosts off, blocked or without server files, keeps the WSL default for the new project', () => {
    const project: ProjectRow = { sourceRepoIds: ['r1'] }
    const settings: NoticeSettings = { localWindowsRuntimeDefault: UBUNTU }
    expect(apply(project, settings, false)).toBeNull()
    expect(project.localWindowsRuntimePreference).toBeUndefined()
    expect(settings.wslRuntimeRetiredNoticeRepoIds).toBeUndefined()
  })

  it('takes new work only where the renderer pickers retire WSL: hosts on and server files shipped', () => {
    const settings = { experimentalWslHosts: true }
    const service = (hasServerFiles: boolean) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only hasServerFiles, install only onStatusesChanged.
      ({ hasServerFiles: () => hasServerFiles, onStatusesChanged: () => () => {} }) as never
    setWslHostService(service(false))
    expect(wslHostsTakeNewWork(settings)).toBe(false)
    setWslHostService(service(true))
    expect(wslHostsTakeNewWork(settings)).toBe(true)
    expect(wslHostsTakeNewWork({ experimentalWslHosts: false })).toBe(false)
    setWslHostService(null)
    expect(wslHostsTakeNewWork(settings)).toBe(false)
  })

  it('an acknowledgement removes only the shown ids, keeping one queued after the window read the list', () => {
    const settings = { wslRuntimeRetiredNoticeRepoIds: ['shown', 'queued-meanwhile'] }
    expect(withoutWslRuntimeRetiredNotices(settings, ['shown'])).toEqual({
      wslRuntimeRetiredNoticeRepoIds: ['queued-meanwhile']
    })
    expect(withoutWslRuntimeRetiredNotices(settings, ['gone'])).toBeNull()
  })
})
