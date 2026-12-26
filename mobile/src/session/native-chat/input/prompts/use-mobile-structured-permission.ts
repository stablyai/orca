import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatApprovalSay } from './mobile-native-chat-approval-say'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import {
  projectStructuredPermission,
  type StructuredApprovalItem,
  type StructuredPermissionContext
} from './mobile-structured-agent-prompts'

/** A chat's approval card, with Orca's own approval words in the phone's language. */
export function useMobileStructuredPermission(
  prompt: StructuredApprovalItem | null,
  context?: string | StructuredPermissionContext | null
): MobileChatPermission | null {
  const say = mobileNativeChatApprovalSay(useMobileTranslation())
  return projectStructuredPermission(prompt, say, context)
}
