// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import type { WslDriveProjectPreview } from '../../../../shared/wsl-move/wsl-drive-project-types'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  updateSettings: vi.fn(async () => {}),
  preview: vi.fn<() => Promise<WslDriveProjectPreview>>(),
  convert: vi.fn(),
  alignLineEndings: vi.fn(async () => {}),
  settings: { wslDriveLegacyGitRepoIds: ['repo-1'] }
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError }
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ settings: mocks.settings }) }
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector: (settings: typeof mocks.settings) => unknown) =>
    selector(mocks.settings)
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: { updateSettings: mocks.updateSettings }
}))

import { WslDriveProjectGitRow } from './WslDriveProjectGitRow'

const resolution: ProjectExecutionRuntimeResolution = {
  status: 'resolved',
  runtime: {
    kind: 'wsl',
    hostPlatform: 'wsl',
    projectId: 'proj-1',
    distro: 'Ubuntu',
    reason: 'project-override',
    cacheKey: 'wsl:Ubuntu'
  }
}

const previewResult: WslDriveProjectPreview = {
  projectId: 'proj-1',
  distro: 'Ubuntu',
  blockers: [],
  repos: []
}

describe('WslDriveProjectGitRow', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.preview.mockResolvedValue(previewResult)
    mocks.convert.mockResolvedValue({ ok: true, preference: 'windows-host' })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        wslDriveProject: {
          preview: mocks.preview,
          convert: mocks.convert,
          alignLineEndings: mocks.alignLineEndings,
          repairWorktrees: vi.fn()
        }
      }
    })
  })

  it('keeps the review step and shows an error toast when updateProject returns false', async () => {
    const updateProject = vi.fn(async () => false)

    render(
      <WslDriveProjectGitRow
        projectId="proj-1"
        repoIds={['repo-1']}
        repoPath="C:\\src\\demo"
        resolution={resolution}
        acceptsNewWork
        updateProject={updateProject}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Use Git for Windows' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Use Git for Windows' }))
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Orca could not switch Git.')
    })
    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(mocks.convert).toHaveBeenCalledWith({ projectId: 'proj-1', alignLineEndings: false })
    expect(mocks.alignLineEndings).not.toHaveBeenCalled()
    expect(mocks.updateSettings).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('leaves legacy mode and returns to idle when updateProject returns true', async () => {
    const updateProject = vi.fn(async () => true)

    render(
      <WslDriveProjectGitRow
        projectId="proj-1"
        repoIds={['repo-1']}
        repoPath="C:\\src\\demo"
        resolution={resolution}
        acceptsNewWork
        updateProject={updateProject}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Use Git for Windows' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Use Git for Windows' }))
    await waitFor(() => {
      expect(mocks.updateSettings).toHaveBeenCalledWith({ wslDriveLegacyGitRepoIds: [] })
    })
    expect(mocks.alignLineEndings).toHaveBeenCalledWith('proj-1')
    expect(mocks.toastError).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    })
  })
})
