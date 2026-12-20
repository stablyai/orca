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
  preview = vi.fn(async () => ({
    projectId: 'p',
    distro: 'Ubuntu',
    repos: [],
    blockers: [
      { kind: 'wsl-authored-worktrees', repoId: 'r', paths: ['/mnt/d/wt'] },
      { kind: 'not-windows-drive', repoId: 'other' }
    ]
  }))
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
  expect(screen.queryByText(/not on a Windows drive/)).toBeNull()
  await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
  expect(repairWorktrees).toHaveBeenCalledWith({ projectId: 'p', repoId: 'r', target: 'windows' })
})
