import { normalizeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { Share } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../session/use-mobile-session-controller'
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
  controller: MobileSessionController,
  tab: MobileSessionTab | null
) {
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const taskFolders = useOptionalRouteCapability('mobile.task-folders.v1')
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
      onPress: async () => {
        const generation = lifetime.current
        const isCurrent = () =>
          generation === lifetime.current && controller.activeSessionTabIdRef.current === file.id
        if (!isCurrent()) {
          return
        }
        try {
          const sharePath =
            controller.client &&
            taskFolders &&
            !isFloatingWorkspaceWorktreeId(controller.worktreeId)
              ? await mobileTaskFilePath(
                  controller.client,
                  controller.worktreeId,
                  relativePath,
                  file.filePath
                )
              : relativePath
          if (!isCurrent()) {
            return
          }
          if (latestUnsaved.current) {
            controller.showToast(t('files.filePreviewActions.saveFirst', 'Save your changes first'))
            return
          }
          share.share({ name: file.title, relativePath: sharePath }, () => {})
        } catch (error) {
          if (isCurrent()) {
            controller.showToast(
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
