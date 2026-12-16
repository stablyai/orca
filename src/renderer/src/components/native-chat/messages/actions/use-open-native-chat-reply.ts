import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { canOpenAgentReplyInLayout } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { AGENT_REPLY_TAB_PREFIX } from '../../../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatReplyMarkdown } from './native-chat-reply-markdown'

export function useOpenNativeChatReply(
  workspaceId: string | null | undefined,
  linkContext: NativeChatFileLinkContext | null | undefined
): ((reply: NativeChatMessage) => void) | undefined {
  const t = useTranslate()
  const openReply = useLatestHandler((reply: NativeChatMessage) => {
    if (!workspaceId) {
      return
    }
    const markdown = nativeChatReplyMarkdown(reply)
    if (!markdown) {
      return
    }
    const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), workspaceId)
    if (!canOpenAgentReplyInLayout(environmentId, workspaceId)) {
      toast.info(
        t(
          'components.native-chat.agentReplyTab.upgradeHost',
          'Update the workspace host to open replies in Markdown tabs.'
        )
      )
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
        agentReplyMarkdown: markdown,
        agentReplyLinkContext: linkContext ?? null
      },
      { preview: false, reopenId: filePath }
    )
  })
  return workspaceId ? openReply : undefined
}
