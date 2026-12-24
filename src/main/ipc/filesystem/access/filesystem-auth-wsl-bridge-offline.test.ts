// Slice 10: a file IPC call into an offline bridge project is refused before any allowed-roots
// lookup or realpath, either of which would touch the distro over 9P.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Path from 'node:path'

// Windows path rules, as on the only platform with a bridge.
vi.mock('node:path', async (importOriginal) => {
  const actual = await importOriginal<typeof Path>()
  return { ...actual.win32, default: actual.win32 }
})

const { resolveAuthorizedPath } = await import('./filesystem-auth')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('../../../wsl/host-lifecycle/wsl-bridge-offline')
const { WslBridgeOfflineError } = await import('../../../wsl/filesystem/wsl-unc-access-gate')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('file access to an offline bridge project', () => {
  const getRepos = vi.fn(() => [])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refusal reads nothing; a pass reads the roots.
  const store = {
    getRepos,
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getSettings: () => ({})
  } as never

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [REPO])
    getRepos.mockClear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('gate on: refuses before reading any allowed root', async () => {
    noteWslBridgeOffline(true)
    await expect(resolveAuthorizedPath(`${REPO}\\src\\a.ts`, store)).rejects.toBeInstanceOf(
      WslBridgeOfflineError
    )
    expect(getRepos).not.toHaveBeenCalled()
  })

  it('gate off: goes on to the allowed-roots check as today', async () => {
    await expect(resolveAuthorizedPath(`${REPO}\\src\\a.ts`, store)).rejects.not.toBeInstanceOf(
      WslBridgeOfflineError
    )
  })
})
