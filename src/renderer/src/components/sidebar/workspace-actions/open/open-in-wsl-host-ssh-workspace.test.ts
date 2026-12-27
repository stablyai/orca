import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getWorkspaceFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import {
  getWorktreeRowLocalPathOpenOwner,
  resolveWorktreeRowOpenInRuntimeOwner
} from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import { getOpenInEntryAvailability, openWorktreePath } from './WorktreeOpenInMenu'

const PATH = '/home/me/app'
const distroRow = { id: `r1::${PATH}`, repoId: 'r1', hostId: 'runtime:wsl-env' as const }
const sshRow = {
  id: `r2::${PATH}`,
  repoId: 'r2',
  hostId: 'ssh:box' as const,
  runtimeOwnerEnvironmentId: 'wsl-env'
}
const sshFolder = {
  id: 'folder:f1',
  hostId: 'runtime:wsl-env' as const,
  runtimeOwnerEnvironmentId: 'wsl-env'
}
const serverSshRow = {
  ...sshRow,
  id: `r3::${PATH}`,
  repoId: 'r3',
  runtimeOwnerEnvironmentId: 'srv'
}
const state = {
  repos: [
    { id: 'r1', connectionId: null, executionHostId: 'runtime:wsl-env' as const },
    { id: 'r2', connectionId: 'box', executionHostId: 'runtime:wsl-env' as const },
    { id: 'r3', connectionId: 'box', executionHostId: 'runtime:srv' as const }
  ],
  worktreesByRepo: { r1: [distroRow], r2: [sshRow], r3: [serverSshRow] },
  folderWorkspaces: [
    {
      id: 'f1',
      projectGroupId: 'g1',
      connectionId: 'box',
      executionHostId: 'runtime:wsl-env' as const
    }
  ],
  projectGroups: [],
  runtimeEnvironments: [{ id: 'wsl-env' }, { id: 'srv' }],
  runtimeEnvironmentCatalogHydrated: true
}
const openInFileManager = vi.fn(async () => ({ ok: true }))
const openInExternalEditor = vi.fn(async () => ({ ok: true }))

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  vi.stubGlobal('window', { api: { shell: { openInFileManager, openInExternalEditor } } })
  registerWindowsPathAccessEnvironments(() => [
    {
      id: 'wsl-env',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
    },
    { id: 'srv' }
  ])
})

afterEach(() => {
  registerWindowsPathAccessEnvironments(() => [])
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function openRow(row: typeof distroRow | typeof sshRow | typeof sshFolder): Promise<void> {
  const owner = resolveWorktreeRowOpenInRuntimeOwner(state, row)
  await openWorktreePath({ target: 'file-manager', worktreePath: PATH, ...owner })
  await openWorktreePath({
    target: 'external-editor',
    worktreePath: PATH,
    command: 'code',
    openInApplicationId: 'vscode',
    ...owner
  })
}

it.each([
  ['project', sshRow],
  ['folder', sshFolder]
])("never opens an SSH %s behind a WSL host as the distro's or this computer's", async (_, row) => {
  await openRow(row)
  expect(openInFileManager).not.toHaveBeenCalled()
  expect(openInExternalEditor).not.toHaveBeenCalled()
  const { connectionId, runtimeEnvironmentId } = resolveWorktreeRowOpenInRuntimeOwner(state, row)
  const vsCode = {
    id: 'vscode',
    label: 'VS Code',
    command: 'code',
    target: 'external-editor' as const
  }
  expect(getOpenInEntryAvailability(vsCode, connectionId, runtimeEnvironmentId)).toMatchObject({
    disabled: true
  })
  expect(getWorktreeRowLocalPathOpenOwner(state, row, null)).toBe('unresolved')
  expect(getWorkspaceFileRevealOwner(state, row.id, { runtimeEnvironmentId: 'wsl-env' })).toBe(
    'unresolved'
  )
})

it('still opens the WSL host’s own workspace, and leaves another server’s owner alone', async () => {
  await openRow(distroRow)
  expect(openInFileManager).toHaveBeenCalledWith(PATH, 'runtime:wsl-env')
  expect(openInExternalEditor).toHaveBeenCalledWith(
    expect.objectContaining({ path: PATH, ownerHostId: 'runtime:wsl-env' })
  )
  expect(
    getWorkspaceFileRevealOwner(state, distroRow.id, { runtimeEnvironmentId: 'wsl-env' })
  ).toBe('runtime:wsl-env')
  expect(getWorktreeRowLocalPathOpenOwner(state, serverSshRow, 'box')).toBe('runtime:srv')
})

it('opens a WSL host’s workspace while its project rows disagree about an SSH target', () => {
  const loading = {
    ...state,
    repos: [...state.repos, { ...state.repos[0]!, connectionId: 'box' }],
    worktreesByRepo: {}
  }
  const row = { ...distroRow, runtimeOwnerEnvironmentId: 'wsl-env' }
  expect(resolveWorktreeRowOpenInRuntimeOwner(loading, row)).toEqual({
    runtimeEnvironmentId: 'wsl-env',
    connectionId: null,
    ownerUnresolved: false
  })
})
