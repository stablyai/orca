import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'

const warning = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { warning } }))

import { warnIfProjectCrossesWslFilesystemBoundary } from './project-wsl-filesystem-boundary-advisory'

const repo: Repo = {
  id: 'r',
  path: 'C:\\code\\app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 0
}
const settings = { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' } } as const

function project(preference?: Project['localWindowsRuntimePreference']): Project {
  return {
    id: 'p',
    displayName: 'app',
    badgeColor: '',
    sourceRepoIds: ['r'],
    createdAt: 0,
    updatedAt: 0,
    ...(preference ? { localWindowsRuntimePreference: preference } : {})
  }
}

describe('WSL filesystem boundary advisory on add', () => {
  beforeEach(() => warning.mockClear())

  it('stays quiet for a new drive project main pinned to Git for Windows', async () => {
    await warnIfProjectCrossesWslFilesystemBoundary(
      repo,
      async () => [project({ kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' })],
      settings
    )
    expect(warning).not.toHaveBeenCalled()
  })

  it('warns when the drive project’s Git runs in WSL', async () => {
    await warnIfProjectCrossesWslFilesystemBoundary(repo, async () => [project()], settings)
    expect(warning).toHaveBeenCalledOnce()
  })

  describe('a drive letter mapped into a distro', () => {
    const mappedRepo: Repo = { ...repo, path: 'W:\\home\\qa\\mapapp3' }
    const open = vi.fn()
    function deps(share: string | null, hosted = true) {
      return {
        driveShare: vi.fn(async (_letter: string) => share),
        moveToHost: vi.fn((_repo: Repo, distro: string) => (hosted ? { distro, open } : null))
      }
    }
    const OLD_TITLE = 'This project is stored on a Windows drive'

    it('classified as the distro’s share: says so, and offers the existing move, only on click', async () => {
      const injected = deps('\\\\wsl.localhost\\orca-qa-g16')
      await warnIfProjectCrossesWslFilesystemBoundary(
        mappedRepo,
        async () => [project()],
        settings,
        injected
      )
      expect(injected.driveShare).toHaveBeenCalledWith('W')
      const [title, options] = warning.mock.calls[0]
      expect(title).toBe("app is orca-qa-g16's own files, opened through a drive letter")
      expect(options.description).toBe(
        'W: maps to orca-qa-g16 over a network share. Git for this project runs in Ubuntu through /mnt/w, which is slow, and fails if that drive is not mounted there.'
      )
      expect(options.action.label).toBe('Move to orca-qa-g16 host…')
      expect(injected.moveToHost).toHaveBeenCalledWith(mappedRepo, 'orca-qa-g16')
      expect(open).not.toHaveBeenCalled()
      options.action.onClick()
      expect(open).toHaveBeenCalledOnce()
    })

    it('with no host for that distro, points to the distro path instead of offering a move', async () => {
      await warnIfProjectCrossesWslFilesystemBoundary(
        mappedRepo,
        async () => [project()],
        settings,
        deps('\\\\wsl$\\orca-qa-g16', false)
      )
      const [, options] = warning.mock.calls[0]
      expect(options.action).toBeUndefined()
      expect(options.description).toContain('Add it from \\\\wsl.localhost\\orca-qa-g16 instead')
    })

    it('unclassified, or mapped to another machine, keeps today’s advisory', async () => {
      for (const share of [null, '\\\\files\\team']) {
        warning.mockClear()
        await warnIfProjectCrossesWslFilesystemBoundary(
          mappedRepo,
          async () => [project()],
          settings,
          deps(share)
        )
        expect(warning.mock.calls[0]?.[0]).toBe(OLD_TITLE)
        expect(warning.mock.calls[0]?.[1].action).toBeUndefined()
      }
    })

    it('a real Windows drive is unchanged, and its letter is never asked about', async () => {
      const injected = deps('\\\\wsl.localhost\\orca-qa-g16')
      await warnIfProjectCrossesWslFilesystemBoundary(
        repo,
        async () => [project()],
        settings,
        injected
      )
      expect(warning.mock.calls[0]?.[0]).toBe(OLD_TITLE)
      expect(injected.driveShare).not.toHaveBeenCalled()
    })

    it('a share of a distro’s own /mnt/<x> is a Windows drive again: today’s advisory', async () => {
      await warnIfProjectCrossesWslFilesystemBoundary(
        mappedRepo,
        async () => [project()],
        settings,
        deps('\\\\wsl.localhost\\orca-qa-g16\\mnt\\d')
      )
      expect(warning.mock.calls[0]?.[0]).toBe(OLD_TITLE)
    })

    it('falls back to today’s advisory when the lookup or the move check fails', async () => {
      const failingLookup = {
        driveShare: vi.fn(async () => {
          throw new Error('lazy import failed')
        }),
        moveToHost: vi.fn(() => null)
      }
      await warnIfProjectCrossesWslFilesystemBoundary(
        mappedRepo,
        async () => [project()],
        settings,
        failingLookup
      )
      expect(warning.mock.calls[0]?.[0]).toBe(OLD_TITLE)

      warning.mockClear()
      const failingMove = {
        driveShare: vi.fn(async () => '\\\\wsl.localhost\\orca-qa-g16'),
        moveToHost: vi.fn((): null => {
          throw new Error('store not ready')
        })
      }
      await warnIfProjectCrossesWslFilesystemBoundary(
        mappedRepo,
        async () => [project()],
        settings,
        failingMove
      )
      expect(warning).toHaveBeenCalledOnce()
      expect(warning.mock.calls[0]?.[0]).toBe(OLD_TITLE)
    })

    it('names each project and keeps one toast per project, so stacked adds never collide', async () => {
      const second: Repo = { ...mappedRepo, id: 'r2', displayName: 'mapapp4' }
      const opened: string[] = []
      const injected = {
        driveShare: vi.fn(async () => '\\\\wsl.localhost\\orca-qa-g16'),
        moveToHost: vi.fn((added: Repo, distro: string) => ({
          distro,
          open: () => opened.push(added.id)
        }))
      }
      for (const added of [mappedRepo, second]) {
        await warnIfProjectCrossesWslFilesystemBoundary(
          added,
          async () => [project()],
          settings,
          injected
        )
      }
      const [first, next] = warning.mock.calls
      expect(first[0]).toBe("app is orca-qa-g16's own files, opened through a drive letter")
      expect(next[0]).toBe("mapapp4 is orca-qa-g16's own files, opened through a drive letter")
      expect(first[1].id).not.toBe(next[1].id)
      // The older toast's button moves the project it names, not the newer one.
      first[1].action.onClick()
      expect(opened).toEqual([mappedRepo.id])
    })
  })
})
