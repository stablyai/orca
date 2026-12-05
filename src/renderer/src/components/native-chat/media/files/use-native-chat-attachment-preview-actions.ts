import { useContext } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import {
  openDocPreviewExternally,
  openDocPreviewSource,
  type DocPreviewDocument
} from '@/components/browser-pane/workspace-doc/doc-preview-document-actions'
import {
  isHtmlFilePath,
  localHtmlFileDestinations
} from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { useTranslate } from '@/i18n/use-translate'
import {
  openFileInBrowserTab,
  useWorkspaceFileBrowserActionPredicate
} from '@/lib/browser/documents/file-preview'
import {
  httpLinkActionDestinationsFor,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { getRelativePathInsideRoot } from '@/lib/path'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStore } from '@/store/index'
import { isAbsoluteChatPath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'

export type NativeChatAttachmentPreviewMenuAction = {
  id: 'orca-browser' | 'system-browser' | 'editor'
  label: string
  onSelect: () => void
}

export function useNativeChatAttachmentPreviewActions({
  path,
  isUnsavedPaste = false,
  canEditInApp = true,
  target,
  runtimeContext,
  onOpened
}: {
  path: string
  isUnsavedPaste?: boolean
  canEditInApp?: boolean
  target: RuntimeClientTarget | null
  runtimeContext?: RuntimeFileOperationArgs | null
  onOpened: () => void
}): NativeChatAttachmentPreviewMenuAction[] {
  const t = useTranslate()
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const fileOpen = useNativeChatFileOpen()
  const effectiveRuntimeContext = runtimeContext ?? imageOwner?.runtimeContext ?? null
  const fileLinkContext = imageOwner?.fileLinkContext ?? null
  const worktreeId =
    fileLinkContext?.worktreeId ??
    effectiveRuntimeContext?.worktreeId ??
    fileOpen?.worktreeId ??
    null
  const worktreePath =
    fileLinkContext?.worktreePath ??
    effectiveRuntimeContext?.worktreePath ??
    fileOpen?.worktreePath ??
    null
  const effectiveTarget = target ?? effectiveRuntimeContext?.target ?? null

  const canShowWorkspaceFileBrowser = useWorkspaceFileBrowserActionPredicate(worktreeId)
  // Subscribe so browser destination ordering updates if the user changes their link setting.
  const openLinksInApp = useAppStore((state) => state.settings?.openLinksInApp)

  if (isUnsavedPaste || !isAbsoluteChatPath(path) || !worktreeId || !effectiveTarget) {
    return []
  }

  const state = useAppStore.getState()
  if (isTwinWorkspace(state, worktreeId)) {
    return []
  }

  const pairedWebEnvId =
    effectiveTarget.kind === 'local' ? getPairedWebClientEnvironmentId(state) : null
  const runtimeEnvironmentId =
    effectiveTarget.kind === 'environment'
      ? effectiveTarget.environmentId
      : (pairedWebEnvId ?? runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId))

  const connectionId = getConnectionIdForFileFromState(state, worktreeId, path)
  if (runtimeEnvironmentId === null && connectionId !== null) {
    return []
  }

  const knownWorktreeRoot = state.getKnownWorktreeById(worktreeId)?.path ?? null
  const worktreeRoot = worktreePath ?? knownWorktreeRoot
  const relativePath = getRelativePathInsideRoot(path, worktreeRoot) ?? path
  const doc: DocPreviewDocument = {
    filePath: path,
    relativePath,
    worktreeId,
    runtimeEnvironmentId,
    externalSshTargetId: null
  }

  const actions: NativeChatAttachmentPreviewMenuAction[] = []

  if (isHtmlFilePath(path)) {
    const canOpenInOrcaBrowser = canShowWorkspaceFileBrowser(path)
    const canOpenInSystemBrowser =
      !isWebClientLocation() && (runtimeEnvironmentId !== null || knownWorktreeRoot !== null)
    const destinations =
      runtimeEnvironmentId === null
        ? localHtmlFileDestinations()
        : httpLinkActionDestinationsFor(
            { openLinksInApp },
            { kind: 'runtime', runtimeEnvironmentId },
            canOpenInOrcaBrowser
          )
    const ordered: HttpLinkDestination[] = [
      destinations.primary,
      ...(destinations.alternate ? [destinations.alternate] : [])
    ]
    for (const destination of ordered) {
      if (destination === 'orca' && canOpenInOrcaBrowser) {
        actions.push({
          id: 'orca-browser',
          label: t(
            'components.native-chat.textAttachmentPreview.openInOrcaBrowser',
            'Open in Orca browser'
          ),
          onSelect: () => {
            const plan = openFileInBrowserTab({ filePath: path, worktreeId })
            if (plan.status === 'unsupported') {
              toast.error(plan.message)
              return
            }
            onOpened()
          }
        })
      } else if (destination === 'system' && canOpenInSystemBrowser) {
        actions.push({
          id: 'system-browser',
          label: t(
            'components.native-chat.textAttachmentPreview.openInSystemBrowser',
            'Open in system browser'
          ),
          onSelect: () => {
            openDocPreviewExternally(doc)
            onOpened()
          }
        })
      }
    }
  }

  if (canEditInApp) {
    actions.push({
      id: 'editor',
      label: t('components.native-chat.textAttachmentPreview.openInEditor', 'Open in editor'),
      onSelect: () => {
        openDocPreviewSource(doc)
        onOpened()
      }
    })
  }

  return actions
}
