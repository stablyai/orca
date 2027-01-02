import { normalizeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { Share } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'
import { useMobileDocumentArtifactShare } from '../sharing/use-mobile-document-artifact-share'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { mobileTaskFilePath } from './mobile-task-file-path'
import { isFloatingWorkspaceWorktreeId } from '../../session/floating-workspace'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useLayoutEffect, useRef } from 'react'

export function useMobileSessionDocumentSharing(
  controller: Pick<
    MobileSessionGroups,
    'route' | 'workspace' | 'connection' | 'tabState' | 'documents' | 'feedback'
  >,
  tab: MobileSessionTab | null
) {
  const { hostId, worktreeId } = controller.route
  const { worktreeHostId } = controller.workspace
  const { connState, client } = controller.connection
  const { activeSessionTabId, activeSessionTabIdRef } = controller.tabState
  const { markdownDocs, fileDocs } = controller.documents
  const { showToast } = controller.feedback
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const taskFolders = useOptionalRouteCapability('mobile.task-folders.v1')
  const file =
    tab?.type === 'markdown' || (tab?.type === 'file' && tab.mode !== 'diff') ? tab : null
  const doc =
    file?.type === 'markdown' ? markdownDocs.get(file.id) : file ? fileDocs.get(file.id) : undefined
  const scope = JSON.stringify([hostId, executionHost, worktreeId, file?.id, activeSessionTabId])
  const share = useMobileFileExplorerShare(scope, worktreeId, showToast)
  const lifetime = useRef(0)
  useLayoutEffect(() => {
    lifetime.current += 1
    return () => {
      lifetime.current += 1
    }
  }, [scope])
  const markdown = doc?.status === 'ready' && 'localContent' in doc ? doc : null
  const content =
    markdown?.localContent ?? (doc?.status === 'ready' && 'content' in doc ? doc.content : null)
  const truncated = doc?.status === 'ready' && 'truncated' in doc && doc.truncated === true
  const unsaved = markdown?.isDirty === true || file?.isDirty === true
  const latestUnsaved = useRef(unsaved)
  useLayoutEffect(() => {
    latestUnsaved.current = unsaved
  }, [unsaved])
  const artifact = useMobileDocumentArtifactShare({
    scope,
    worktreeId,
    executionHostId: normalizeExecutionHostId(worktreeHostId),
    isCurrent: () => activeSessionTabIdRef.current === file?.id,
    path: file?.filePath || file?.relativePath || '',
    name: file?.title || '',
    content,
    truncated,
    client,
    showToast
  })
  const actions: ActionSheetAction[] = []
  const relativePath = file?.relativePath
  if (relativePath && file && share) {
    actions.push({
      id: 'shareFile',
      label: t('files.documentSharing.shareFile', 'Share / Save to device'),
      icon: Share,
      loading: share.sharing !== null,
      disabled: unsaved || connState !== 'connected',
      hint: unsaved
        ? t('files.filePreviewActions.saveFirst', 'Save your changes first')
        : undefined,
      closeBeforePress: true,
      onPress: async () => {
        const generation = lifetime.current
        const isCurrent = () =>
          generation === lifetime.current && activeSessionTabIdRef.current === file.id
        if (!isCurrent()) {
          return
        }
        try {
          const sharePath =
            client && taskFolders && !isFloatingWorkspaceWorktreeId(worktreeId)
              ? await mobileTaskFilePath(client, worktreeId, relativePath, file.filePath)
              : relativePath
          if (!isCurrent()) {
            return
          }
          if (latestUnsaved.current) {
            showToast(t('files.filePreviewActions.saveFirst', 'Save your changes first'))
            return
          }
          share.share({ name: file.title, relativePath: sharePath }, () => {})
        } catch (error) {
          if (isCurrent()) {
            showToast(
              error instanceof Error
                ? error.message
                : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
                    name: file.title
                  })
            )
          }
        }
      }
    })
  }
  if (file && artifact.action) {
    actions.push(artifact.action)
  }
  return { actions, sheet: artifact.sheet }
}
