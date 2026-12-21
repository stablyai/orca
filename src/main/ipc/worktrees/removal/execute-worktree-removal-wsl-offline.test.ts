import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const NOTES = '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes'
const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'
const repo: Repo = {
  id: 'web',
  path: 'C:\\src\\web',
  displayName: 'web',
  badgeColor: '',
  addedAt: 0
}
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  noteWslBridgeOffline(true)
  setWslBridgeOfflineProjectRoots(() => [{ path: MIRRORED, driveProject: true }, NOTES])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
})

it('refuses a forced delete of a workspace inside an offline distro before reading anything', async () => {
  // Any read of the store, runtime or window means the removal went on past the refusal.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member read throws, so the test fails if one is used.
  const untouched = new Proxy(
    {},
    {
      get: () => {
        throw new Error('read past the offline refusal')
      }
    }
  ) as WorktreeIpcContext
  await expect(
    executeWorktreeRemoval(
      untouched,
      { worktreeId: `web::${MIRRORED}`, force: true },
      repo,
      'web',
      MIRRORED,
      'local'
    )
  ).rejects.toBeInstanceOf(WslBridgeOfflineError)
})

it('lets a plain folder workspace of an offline WSL folder project go on to its removal', async () => {
  const folderRepo: Repo = { ...repo, id: 'notes', path: NOTES, kind: 'folder' }
  // The folder removal's first store read means the admission let it through.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member read throws a marker the test expects.
  const reached = new Proxy(
    {},
    {
      get: () => {
        throw new Error('reached folder removal')
      }
    }
  ) as WorktreeIpcContext
  await expect(
    executeWorktreeRemoval(
      reached,
      { worktreeId: `notes::${NOTES}::workspace:1`, force: true },
      folderRepo,
      'notes',
      NOTES,
      'local'
    )
  ).rejects.toThrow('reached folder removal')
})
