import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { AGENT_REPLY_TAB_PREFIX } from '../../../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatReplyMarkdown } from './native-chat-reply-markdown'

export function useOpenNativeChatReply(
  workspaceId: string | null | undefined,
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): ((reply: NativeChatMessage, turnKey: string | undefined) => void) | undefined {
  const t = useTranslate()
  const openReply = useLatestHandler((reply: NativeChatMessage, turnKey: string | undefined) => {
    if (!workspaceId) {
      return
    }
    const markdown = nativeChatReplyMarkdown(rows, turnKeys, reply, turnKey)
    if (!markdown) {
      return
    }
    const filePath = AGENT_REPLY_TAB_PREFIX + createNonSecureContextUuid()
    void appStoreActions.openFile(
      {
        filePath,
        relativePath: t('components.native-chat.agentReplyTab.title', 'Agent reply'),
        worktreeId: workspaceId,
        language: 'markdown',
        mode: 'agent-reply',
        readOnly: true,
        agentReplyMarkdown: markdown
      },
      { preview: false, reopenId: filePath }
    )
  })
  return workspaceId ? openReply : undefined
}
