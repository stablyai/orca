import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import { applyNewWindowsDriveProjectDefault } from './wsl-drive-project-new-default'
import { knownDriveLocality } from './wsl-drive-project-drive-locality'

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const GIT_REPO = { path: 'C:\\code\\app', kind: 'git' as const }
const ON_WINDOWS = () => 'windows' as const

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
    type Answer = 'windows' | 'wsl' | 'unknown'
    const answer = (locality: Answer): Answer => locality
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
