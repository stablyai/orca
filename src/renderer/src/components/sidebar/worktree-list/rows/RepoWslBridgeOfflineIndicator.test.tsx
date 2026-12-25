// @vitest-environment happy-dom
// An offline repo on a Windows drive seen through WSL opens at its drive path; the conversion must
// take its project's local repos, or main refuses it as a split project.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { RepoWslBridgeOfflineIndicator } from './RepoWslBridgeOfflineIndicator'

const repo: Repo = {
  id: 'app',
  path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
}

const project = (id: string, sourceRepoIds: string[]): Project => ({
  id,
  displayName: id,
  badgeColor: '#000',
  sourceRepoIds,
  createdAt: 0,
  updatedAt: 0
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWslBridgeDistroRegistry.setState({ registry: null })
})

describe("an offline Windows-drive repo's header", () => {
  it("offers its drive path for every local repo of the repo's project", async () => {
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: { wslHosts: {} },
      wslMove: { distroRegistrations: vi.fn(async () => [{ name: 'Ubuntu', version: 2 }]) }
    })
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/test'), experimentalWslHosts: true },
      wslHostsAcceptNewWork: true,
      wslBridgeOffline: true,
      repos: [
        repo,
        { ...repo, id: 'lib', path: 'C:\\src\\lib' },
        // Another host's checkout never follows this computer's runtime, so it isn't sent.
        { ...repo, id: 'ssh', path: '/home/me/app', connectionId: 'ssh-1' }
      ],
      projects: [project('p1', ['app', 'lib', 'ssh']), project('p2', ['other'])]
    })
    render(<RepoWslBridgeOfflineIndicator repo={repo} distro="Ubuntu" drive />)
    const trigger = await screen.findByRole('button', { name: 'Offline: opened through Ubuntu' })
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open at C:\\src\\app…' }))
    expect(useAppStore.getState().activeModal).toBe('wsl-drive-unc-convert')
    expect(useAppStore.getState().modalData).toMatchObject({
      distro: 'Ubuntu',
      drivePath: 'C:\\src\\app',
      repoIds: ['app', 'lib']
    })
  })
})
