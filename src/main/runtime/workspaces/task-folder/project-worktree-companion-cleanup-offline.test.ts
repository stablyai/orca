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
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('removing an offline Task Folder', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [ROOT])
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
})
