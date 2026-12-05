import { normalizeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { Share } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../session/use-mobile-session-controller'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'
import { useMobileDocumentArtifactShare } from '../sharing/use-mobile-document-artifact-share'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'

export function useMobileSessionDocumentSharing(
  controller: MobileSessionController,
  tab: MobileSessionTab | null
) {
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const file =
    tab?.type === 'markdown' || (tab?.type === 'file' && tab.mode !== 'diff') ? tab : null
  const doc =
    file?.type === 'markdown'
      ? controller.markdownDocs.get(file.id)
      : file
        ? controller.fileDocs.get(file.id)
        : undefined
  const scope = JSON.stringify([
    controller.hostId,
    executionHost,
    controller.worktreeId,
    file?.id,
    controller.activeSessionTabId
  ])
  const share = useMobileFileExplorerShare(scope, controller.worktreeId, controller.showToast)
  const markdown = doc?.status === 'ready' && 'localContent' in doc ? doc : null
  const content =
    markdown?.localContent ?? (doc?.status === 'ready' && 'content' in doc ? doc.content : null)
  const truncated = doc?.status === 'ready' && 'truncated' in doc && doc.truncated === true
  const unsaved = markdown?.isDirty === true || file?.isDirty === true
  const artifact = useMobileDocumentArtifactShare({
    scope,
    worktreeId: controller.worktreeId,
    executionHostId: normalizeExecutionHostId(controller.worktreeHostId),
    isCurrent: () => controller.activeSessionTabIdRef.current === file?.id,
    path: file?.filePath || file?.relativePath || '',
    name: file?.title || '',
    content,
    truncated,
    client: controller.client,
    showToast: controller.showToast
  })
  const actions: ActionSheetAction[] = []
  const relativePath = file?.relativePath
  if (relativePath && file && share) {
    actions.push({
      id: 'shareFile',
      label: t('files.documentSharing.shareFile', 'Share / Save to device'),
      icon: Share,
      loading: share.sharing !== null,
      disabled: unsaved || controller.connState !== 'connected',
      hint: unsaved
        ? t('files.filePreviewActions.saveFirst', 'Save your changes first')
        : undefined,
      closeBeforePress: true,
      onPress: () => {
        if (controller.activeSessionTabIdRef.current === file.id) {
          share.share({ name: file.title, relativePath }, () => {})
        }
      }
    })
  }
  if (file && artifact.action) {
    actions.push(artifact.action)
  }
  return { actions, sheet: artifact.sheet }
}
