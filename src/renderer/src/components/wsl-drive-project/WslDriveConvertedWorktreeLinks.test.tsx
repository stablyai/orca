// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { resolveProjectExecutionRuntime } from '../../../../shared/execution-host/project-execution-runtime'
import { WslDriveProjectGitRow } from './WslDriveProjectGitRow'

let preview: ReturnType<typeof vi.fn>
let repairWorktrees: ReturnType<typeof vi.fn>

beforeEach(() => {
  const first = {
    projectId: 'p',
    distro: 'Ubuntu',
    repos: [],
    blockers: [{ kind: 'wsl-authored-worktrees', repoId: 'r', paths: ['/mnt/d/wt'] }]
  }
  preview = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValue({ ...first, blockers: [] })
  repairWorktrees = vi.fn(async () => ({ outcome: 'repaired', repaired: 1 }))
  vi.stubGlobal('api', { ...window.api, wslDriveProject: { preview, repairWorktrees } })
  useAppStore.setState({ settings: getDefaultSettings('/home/test') })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers Repair for WSL Git worktree links on a project already on Git for Windows', async () => {
  render(
    <WslDriveProjectGitRow
      projectId="p"
      repoIds={['r']}
      repoPath="C:\src\app"
      runsWindowsGit
      acceptsNewWork={false}
      resolution={resolveProjectExecutionRuntime({
        appPlatform: 'win32',
        projectId: 'p',
        projectRuntimePreference: { kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' },
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })}
      updateProject={() => undefined}
    />
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Repair' }))
  expect(preview).toHaveBeenCalledWith('p', 'windows')
  // The re-check finds nothing left, so the list (not just a busy button) goes away.
  await waitFor(() => expect(screen.queryByText(/\/mnt\/d\/wt/)).toBeNull())
  expect(screen.queryByRole('button', { name: /Repair/ })).toBeNull()
  expect(repairWorktrees).toHaveBeenCalledWith({ projectId: 'p', repoId: 'r', target: 'windows' })
})
