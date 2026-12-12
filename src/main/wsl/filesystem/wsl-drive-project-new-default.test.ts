import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import {
  applyNewWindowsDriveProjectDefault,
  newWindowsDriveProjectRuntimePreference,
  withoutWslRuntimeRetiredNotices,
  wslHostsTakeNewWork
} from './wsl-drive-project-new-default'
import { knownDriveLocality } from './wsl-drive-project-drive-locality'
import { setWslHostService } from '../host-lifecycle/wsl-host-service-instance'

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const GIT_REPO = { path: 'C:\\code\\app', kind: 'git' as const }
const FOLDER = { path: 'D:\\notes', kind: 'folder' as const }
const ON_WINDOWS = () => 'windows' as const

function preferenceFor(
  repo: { path: string; kind: 'git' | 'folder'; connectionId?: string | null },
  globalWindowsRuntimeDefault: unknown,
  links: string[] | null = [],
  driveLocality: (path: string) => 'windows' | 'wsl' | 'unknown' = ON_WINDOWS
) {
  return newWindowsDriveProjectRuntimePreference({
    platform: 'win32',
    repo,
    globalWindowsRuntimeDefault,
    readWorktreeLinks: () => links,
    driveLocality
  })
}

type ProjectRow = Pick<Project, 'sourceRepoIds' | 'localWindowsRuntimePreference'>
type NoticeSettings = Pick<
  GlobalSettings,
  'localWindowsRuntimeDefault' | 'experimentalWslHosts' | 'wslRuntimeRetiredNoticeRepoIds'
>

function apply(project: ProjectRow, settings: NoticeSettings, hostsTakeNewWork = true) {
  const state = { projects: [project], settings }
  return applyNewWindowsDriveProjectDefault(
    () => state,
    { id: 'r1', ...GIT_REPO },
    () => {},
    {
      platform: 'win32',
      readWorktreeLinks: () => [],
      driveLocality: ON_WINDOWS,
      wslHostsTakeNewWork: () => hostsTakeNewWork
    }
  ).now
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

  it('leaves a drive mapped into a distro, or not known to be Windows, alone', () => {
    const W = { path: 'W:\\app', kind: 'git' as const }
    expect(preferenceFor(W, UBUNTU, [], () => 'wsl')).toBeNull()
    expect(preferenceFor(W, UBUNTU, [], () => 'unknown')).toBeNull()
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
        driveLocality: ON_WINDOWS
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

  describe('a drive other than C:, with no last-known answer for the letter', () => {
    const W_REPO = { id: 'r1', path: 'W:\\home\\qa\\mapapp', kind: 'git' as const }
    const readWorktreeLinks = vi.fn((): string[] | null => [])
    const COLD = {
      platform: 'win32' as const,
      readWorktreeLinks,
      // As shipped: only C: is known without asking Windows.
      driveLocality: knownDriveLocality,
      wslHostsTakeNewWork: () => true
    }
    type Answer = { locality: 'windows' | 'wsl' | 'unknown'; retryInMs: number | null }
    const answer = (locality: Answer['locality'], retryInMs: number | null = null): Answer => ({
      locality,
      retryInMs
    })
    function state() {
      const project: ProjectRow = { sourceRepoIds: ['r1', 'r2'] }
      const settings: NoticeSettings = { localWindowsRuntimeDefault: UBUNTU }
      return { projects: [project], settings }
    }
    function addW(
      s: ReturnType<typeof state>,
      lookUp: (letter: string) => Promise<Answer>,
      env = COLD
    ) {
      const laterPins: { update: unknown; repoIds: readonly string[] }[] = []
      const notice = applyNewWindowsDriveProjectDefault(
        () => s,
        W_REPO,
        (update, repoIds) => laterPins.push({ update, repoIds }),
        env,
        lookUp
      )
      return { ...notice, laterPins }
    }

    afterEach(() => {
      readWorktreeLinks.mockClear()
      vi.useRealTimers()
    })

    it('a drive freshly found mapped into WSL gets no pin and no notice, and no `.git` read', async () => {
      const s = state()
      const lookUp = vi.fn(async () => answer('wsl'))
      const add = addW(s, lookUp)
      expect(add.now).toBeNull()
      await add.settled
      expect(lookUp).toHaveBeenCalledWith('W')
      expect(add.laterPins).toEqual([])
      expect(s.projects[0].localWindowsRuntimePreference).toBeUndefined()
      expect(s.settings.wslRuntimeRetiredNoticeRepoIds).toBeUndefined()
      // The share may be the distro's: nothing on it is read before Windows answers.
      expect(readWorktreeLinks).not.toHaveBeenCalled()
    })

    it("a drive found to be this computer's is pinned once the lookup answers, re-routing every repo", async () => {
      const s = state()
      const add = addW(s, async () => answer('windows'))
      expect(s.projects[0].localWindowsRuntimePreference).toBeUndefined()
      await add.settled
      expect(add.laterPins).toEqual([
        { update: { wslRuntimeRetiredNoticeRepoIds: ['r1'] }, repoIds: ['r1', 'r2'] }
      ])
      expect(s.projects[0].localWindowsRuntimePreference).toEqual({ kind: 'windows-host' })
      // Only after the answer are its worktree links read (a WSL-made worktree keeps it on WSL).
      expect(readWorktreeLinks).toHaveBeenCalled()
    })

    it('an undecided lookup pins nothing; one backing off asks once more when the backoff ends', async () => {
      const undecided = state()
      await addW(undecided, async () => answer('unknown')).settled
      expect(undecided.projects[0].localWindowsRuntimePreference).toBeUndefined()

      vi.useFakeTimers()
      const s = state()
      const lookUp = vi
        .fn<(letter: string) => Promise<Answer>>()
        .mockResolvedValueOnce(answer('unknown', 60_000))
        .mockResolvedValue(answer('windows'))
      const add = addW(s, lookUp)
      await add.settled
      expect(s.projects[0].localWindowsRuntimePreference).toBeUndefined()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(lookUp).toHaveBeenCalledTimes(2)
      expect(s.projects[0].localWindowsRuntimePreference).toEqual({ kind: 'windows-host' })
      expect(add.laterPins).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(lookUp).toHaveBeenCalledTimes(2)
    })

    it('asks nothing when no pin could follow, and never writes over a removal or a choice made meanwhile', async () => {
      const lookUp = vi.fn(async () => answer('windows'))
      await addW(state(), lookUp, { ...COLD, wslHostsTakeNewWork: () => false }).settled
      expect(lookUp).not.toHaveBeenCalled()

      const chosen = state()
      const chooseDuringLookup = vi.fn(async () => {
        chosen.projects[0].localWindowsRuntimePreference = UBUNTU
        return answer('windows')
      })
      const choice = addW(chosen, chooseDuringLookup)
      await choice.settled
      expect(choice.laterPins).toEqual([])
      expect(chosen.projects[0].localWindowsRuntimePreference).toEqual(UBUNTU)

      const removed = state()
      const removeDuringLookup = vi.fn(async () => {
        removed.projects.length = 0
        return answer('windows')
      })
      const removal = addW(removed, removeDuringLookup)
      await removal.settled
      expect(removal.laterPins).toEqual([])
      expect(removed.settings.wslRuntimeRetiredNoticeRepoIds).toBeUndefined()
    })
  })
})
