import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'

export function assertTaskFolderMembersOnlineForRemoval(
  members: readonly TaskFolderMemberCheckout[]
): void {
  for (const member of members) {
    if (member.kind === 'folder') {
      // Cleanup never touches a folder referenced in place, so its distro being offline doesn't matter.
      if (path.resolve(member.checkoutPath) !== path.resolve(member.sourcePath)) {
        assertWslBridgePathOnline(member.checkoutPath)
      }
      continue
    }
    assertWslBridgePathOnline(member.checkoutPath)
    // Removing a git checkout runs git in its source repo.
    assertWslBridgePathOnline(member.sourcePath)
  }
}
