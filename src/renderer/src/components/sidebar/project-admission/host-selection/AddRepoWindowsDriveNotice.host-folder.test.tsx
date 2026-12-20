// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { WSL_HOST_WINDOWS_DRIVE_REFUSAL_KIND } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { AddRepoWindowsDriveNotice } from './AddRepoWindowsDriveNotice'
import { useWslHostWindowsDriveFolderAdd } from './use-wsl-host-windows-drive-folder-add'

const LABEL = 'Keep on C:\\, run agents in Ubuntu'
const refusal = { kind: WSL_HOST_WINDOWS_DRIVE_REFUSAL_KIND, windowsPath: 'C:\\src\\app' } as const

function Harness({ hostId, onAdded }: { hostId: string; onAdded: () => void }) {
  const addForAgents = useWslHostWindowsDriveFolderAdd({
    selectedHostId: hostId === 'local' ? 'local' : `runtime:${hostId}`,
    onRefused: () => undefined,
    onAdded
  })
  return (
    <AddRepoWindowsDriveNotice
      refusal={refusal}
      onAddOnThisComputer={null}
      addForAgents={addForAgents}
    />
  )
}

let addRepoPath: ReturnType<typeof vi.fn>
beforeEach(() => {
  addRepoPath = vi.fn(async (path: string) => ({ id: 'host-r', path }))
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and the WSL deployment's distro
    runtimeEnvironments: [
      { id: 'wsl-env', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } },
      { id: 'ssh-env', orcadDeployment: null }
    ] as unknown as AppState['runtimeEnvironments'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test only observes the call
    addRepoPath: addRepoPath as unknown as AppState['addRepoPath']
  })
})
afterEach(() => cleanup())

it('offers the agents-only folder on a WSL host and adds the refused drive folder there', async () => {
  const onAdded = vi.fn()
  render(<Harness hostId="wsl-env" onAdded={onAdded} />)
  expect(screen.getByRole('alert').textContent).toContain('For agents and terminals only.')
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: LABEL }))
  })
  expect(addRepoPath).toHaveBeenCalledWith('/mnt/c/src/app', 'folder', {
    runtimeEnvironmentId: 'wsl-env',
    allowWindowsDrive: true,
    onWindowsDriveRefusal: expect.any(Function)
  })
  expect(onAdded).toHaveBeenCalledTimes(1)
})

it('is not offered on a host that is not a WSL host', () => {
  render(<Harness hostId="ssh-env" onAdded={() => undefined} />)
  expect(screen.queryByRole('button', { name: LABEL })).toBeNull()
})
