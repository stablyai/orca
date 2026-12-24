import { useCallback } from 'react'
import { toast } from 'sonner'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { wslMovedProjectOfChatWorkspace } from '@/store/repos/wsl-moved-chat-host-workspace'
import { wslMovedProjectHostRegistered } from '@/store/repos/wsl-moved-project-host-row'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatTabOwnerWorktreeId } from '../../pane/ownership/use-native-chat-tab-owner'
import { showFileLinkUnresolvedToast } from './native-chat-file-link-toasts'

/** Says why a moved chat's file link opens nothing; undefined for a chat whose project didn't move. */
export function useNativeChatMovedFileRefusal(
  tabId: string
): CommentMarkdownLinkClickHandler | undefined {
  const t = useTranslate()
  const owner = useNativeChatTabOwnerWorktreeId(tabId)
  const project = useAppStoreFields(['wslMovedProjects'], (state) =>
    owner ? wslMovedProjectOfChatWorkspace(state, owner) : null
  )
  const hostKnown = useAppStoreFields(
    ['runtimeEnvironments'],
    ({ runtimeEnvironments }) =>
      project !== null && wslMovedProjectHostRegistered(runtimeEnvironments, project)
  )
  const refuse = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) => {
      const route = routeNativeChatHref(href)
      if (!project || route.kind !== 'file') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (hostKnown) {
        showFileLinkUnresolvedToast(route.pathText)
        return
      }
      toast.error(
        t(
          'components.native-chat.fileLinks.movedHostMissing',
          'This project moved to the {{distro}} host. Add that host to open its files.',
          { distro: project.distro }
        )
      )
    },
    [hostKnown, project, t]
  )
  return project ? refuse : undefined
}
