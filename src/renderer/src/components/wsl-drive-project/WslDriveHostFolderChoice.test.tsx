// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { WslDriveRuntimeProjectAsk } from './WslDriveRuntimeProjectAsk'

const LABEL = 'Keep on C:\\, run agents in Ubuntu'
const windowsRepo: Repo = {
  id: 'r',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 1
}
const ask = {
  projectId: 'p',
  displayName: 'app',
  distro: 'Ubuntu',
  cloneUrl: null,
  hasWslFolder: false,
  otherDistro: null
}

let preview: ReturnType<typeof vi.fn>
let convert: ReturnType<typeof vi.fn>
let addRepoPath: ReturnType<typeof vi.fn>
let updateSettingsOrThrow: ReturnType<typeof vi.fn>

beforeEach(() => {
  preview = vi.fn(async () => ({ repos: [], blockers: [] }))
  convert = vi.fn()
  vi.stubGlobal('api', { ...window.api, wslDriveProject: { preview, convert } })
  addRepoPath = vi.fn(async (path: string) => {
    const added: Repo = {
      id: 'host-r',
      path,
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 2,
      kind: 'folder',
      executionHostId: 'runtime:wsl-env'
    }
    useAppStore.setState({ repos: [...useAppStore.getState().repos, added] })
    return added
  })
  updateSettingsOrThrow = vi.fn(async () => undefined)
  useAppStore.setState({
    settings: getDefaultSettings('/home/test'),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only id and sourceRepoIds
    projects: [
      { id: 'p', displayName: 'app', sourceRepoIds: ['r'] }
    ] as unknown as AppState['projects'],
    repos: [windowsRepo],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only id and the WSL deployment's distro
    runtimeEnvironments: [
      { id: 'wsl-env', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ] as unknown as AppState['runtimeEnvironments'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test only observes the call
    addRepoPath: addRepoPath as unknown as AppState['addRepoPath'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test only observes the call
    updateSettingsOrThrow: updateSettingsOrThrow as unknown as AppState['updateSettingsOrThrow']
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('adds the agents-only folder only after Confirm, says so, and does not go on to Run on Windows', async () => {
  render(<WslDriveRuntimeProjectAsk ask={ask} onReviewing={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: LABEL }))
  expect(addRepoPath).not.toHaveBeenCalled()
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Confirm',
    'Back'
  ])
  screen.getByRole('button', { name: 'Confirm' }).focus()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  })
  expect(document.activeElement).toBe(screen.getByTestId('wsl-drive-host-folder-added'))
  expect(addRepoPath).toHaveBeenCalledWith('/mnt/c/src/app', 'folder', {
    runtimeEnvironmentId: 'wsl-env',
    allowWindowsDrive: true,
    displayName: 'app'
  })
  expect(screen.getByRole('status').textContent).toContain('app was added to Ubuntu')
  expect(screen.queryByRole('button', { name: 'Run on Windows' })).toBeNull()
  expect(preview).not.toHaveBeenCalled()
  expect(convert).not.toHaveBeenCalled()
  // Held back like "Not now", so Done doesn't bring the declined offer straight back.
  expect(updateSettingsOrThrow).toHaveBeenCalledWith({
    wslDriveRuntimeAsk: { notNowUntil: expect.any(Number), answeredProjectIds: ['p'] }
  })
})

it('returns to the full card on Back without adding', () => {
  render(<WslDriveRuntimeProjectAsk ask={ask} onReviewing={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: LABEL }))
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByRole('button', { name: LABEL })).toBeTruthy()
  expect(addRepoPath).not.toHaveBeenCalled()
})

it('stays on the confirm step, with nothing held back, when the add fails', async () => {
  addRepoPath.mockResolvedValueOnce(null)
  render(<WslDriveRuntimeProjectAsk ask={ask} onReviewing={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: LABEL }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  })
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy()
  expect(updateSettingsOrThrow).not.toHaveBeenCalled()
})

it('cannot be chosen while the Windows check runs, whose answer would replace it', async () => {
  const check = Promise.withResolvers<unknown>()
  preview.mockReturnValueOnce(check.promise)
  render(<WslDriveRuntimeProjectAsk ask={ask} onReviewing={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Run on Windows' }))
  fireEvent.click(screen.getByRole('button', { name: LABEL }))
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  await act(async () => check.resolve({ repos: [], blockers: [] }))
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
})

it('is not offered when part of the project lives inside the distro', () => {
  render(
    <WslDriveRuntimeProjectAsk ask={{ ...ask, hasWslFolder: true }} onReviewing={() => undefined} />
  )
  expect(screen.queryByRole('button', { name: LABEL })).toBeNull()
})
