import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import { readMobileNativeChatOfflineSends } from '../delivery/mobile-native-chat-offline-sends'
import { readMobileNativeChatDraftInputs } from './mobile-native-chat-draft-inputs'
import { hasTypedMobileNativeChatText } from './mobile-native-chat-draft-table'

/** Whether a chat's tab holds something written, attached or queued on this phone that its close would delete. */
export function mobileNativeChatHoldsUnsent(
  route: { hostId: string; worktreeId: string },
  tabId: string
): boolean {
  const scope = mobileNativeChatScopeKey(route.hostId, route.worktreeId, tabId)
  if (scope === null) {
    return false
  }
  const { images, files, pending = 0 } = readMobileNativeChatDraftInputs(scope)
  return (
    images.length > 0 ||
    files.length > 0 ||
    // Picked and still uploading.
    pending > 0 ||
    readMobileNativeChatOfflineSends(scope).length > 0 ||
    hasTypedMobileNativeChatText(scope)
  )
}
