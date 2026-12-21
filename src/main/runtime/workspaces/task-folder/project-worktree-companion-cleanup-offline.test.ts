import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { assertCompanionMembersCleanForRemoval } from './project-worktree-companion-cleanup'

const ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\task'
const member: TaskFolderMemberCheckout = {
  memberId: 'api',
  kind: 'git',
  displayName: 'api',
  relativePath: 'api',
  sourcePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\api',
  checkoutPath: `${ROOT}\\api`
}
const DOCS = '\\\\wsl.localhost\\Ubuntu\\home\\me\\docs'
const DRIVE_ROOT = 'C:\\Users\\me\\orca\\workspaces\\task'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('removing an offline Task Folder', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [ROOT, DOCS, member.sourcePath])
    noteWslBridgeOffline(true)
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it.each([false, true])(
    'refuses as offline in the preflight, before any terminal is stopped (force: %s)',
    async (force) => {
      await expect(
        assertCompanionMembersCleanForRemoval({ members: [member], anchorCheckoutPath: '', force })
      ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    }
  )

  it.each([false, true])(
    'removes a drive Task Folder that only references an offline WSL folder in place (force: %s)',
    async (force) => {
      const docs: TaskFolderMemberCheckout = {
        memberId: 'docs',
        kind: 'folder',
        displayName: 'docs',
        relativePath: 'docs',
        sourcePath: DOCS,
        checkoutPath: DOCS
      }
      await expect(
        assertCompanionMembersCleanForRemoval({ members: [docs], anchorCheckoutPath: '', force })
      ).resolves.toBeUndefined()
    }
  )

  it.each([false, true])(
    'refuses a drive checkout whose source repo is offline, before any terminal is stopped (force: %s)',
    async (force) => {
      const api = { ...member, checkoutPath: `${DRIVE_ROOT}\\api` }
      await expect(
        assertCompanionMembersCleanForRemoval({ members: [api], anchorCheckoutPath: '', force })
      ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    }
  )
})
