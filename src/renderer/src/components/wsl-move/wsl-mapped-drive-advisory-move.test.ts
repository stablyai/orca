import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const openWslMoveDialogFor = vi.hoisted(() => vi.fn())
vi.mock('./wsl-move-entry', () => ({ openWslMoveDialogFor }))

import { classifiedDriveShare, moveToWslHostAction } from './wsl-mapped-drive-advisory-move'

const G16_HOST = {
  id: 'env-g16',
  name: 'orca-qa-g16',
  orcadDeployment: {
    kind: 'wsl' as const,
    distro: 'orca-qa-g16',
    localPort: 7000,
    remotePort: 7001
  }
}
const mappedDrives = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { wslHosts: {} }, wslDriveProject: { mappedDrives } }
  })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), experimentalWslHosts: true },
    wslHostsAcceptNewWork: true,
    wslHostServerFiles: 'present',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the move reads only name and orcadDeployment
    runtimeEnvironments: [G16_HOST] as never
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('the move the mapped-drive advisory offers', () => {
  it('opens the existing move dialog with only this project checked, and only on click', () => {
    const action = moveToWslHostAction({ id: 'r1' }, 'ORCA-QA-G16')
    expect(action?.distro).toBe('orca-qa-g16')
    expect(openWslMoveDialogFor).not.toHaveBeenCalled()
    action?.open()
    expect(openWslMoveDialogFor).toHaveBeenCalledWith('orca-qa-g16', { kind: 'repo', id: 'r1' })
  })

  it('offers no move without server files, with hosts not taking new work, or with no host for the distro', () => {
    useAppStore.setState({ wslHostServerFiles: 'missing' })
    expect(moveToWslHostAction({ id: 'r1' }, 'orca-qa-g16')).toBeNull()
    useAppStore.setState({ wslHostServerFiles: 'present', wslHostsAcceptNewWork: false })
    expect(moveToWslHostAction({ id: 'r1' }, 'orca-qa-g16')).toBeNull()
    useAppStore.setState({ wslHostsAcceptNewWork: true })
    expect(moveToWslHostAction({ id: 'r1' }, 'Ubuntu')).toBeNull()
  })
})

describe('the drive share the advisory reads', () => {
  it('is main’s answer for the letter', async () => {
    mappedDrives.mockResolvedValue([
      { letter: 'D', share: null },
      { letter: 'W', share: '\\\\wsl.localhost\\orca-qa-g16' }
    ])
    await expect(classifiedDriveShare('W')).resolves.toBe('\\\\wsl.localhost\\orca-qa-g16')
    // Settled answers only: a cold letter is not classified for the advisory.
    expect(mappedDrives).toHaveBeenCalledWith(['W'], { knownOnly: true })
  })

  it('is unknown when main fails, has no answer, or there is no drive bridge', async () => {
    mappedDrives.mockRejectedValueOnce(new Error('ipc closed'))
    await expect(classifiedDriveShare('W')).resolves.toBeNull()
    mappedDrives.mockResolvedValueOnce([])
    await expect(classifiedDriveShare('W')).resolves.toBeNull()
    vi.stubGlobal('window', { api: {} })
    await expect(classifiedDriveShare('W')).resolves.toBeNull()
  })
})
