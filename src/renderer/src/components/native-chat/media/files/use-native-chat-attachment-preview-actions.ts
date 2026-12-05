import { useCallback, useContext, useMemo } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import {
  httpLinkActionDestinationsFor,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { isAbsoluteChatPath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { resolveNativeChatFileLink } from '../../links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { resolveNativeChatHttpLinkSourceOwner } from '../../links/actions/native-chat-http-link-source-owner'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import {
  nativeChatFileOpenDeps,
  nativeChatLinkActions
} from '../../links/actions/native-chat-link-target-actions'
import {
  nativeChatImageFileLinkContext,
  NativeChatMarkdownImageOwnerContext
} from '../images/native-chat-markdown-image-owner'

export type NativeChatAttachmentPreviewMenuAction = {
  id: 'orca-browser' | 'system-browser' | 'editor'
  label: string
  onSelect: () => void
}

export type NativeChatAttachmentPreviewMenu = {
  hasMenu: boolean
  getActions: () => NativeChatAttachmentPreviewMenuAction[]
}

function buildPreviewMenuActions({
  path,
  fileLinkContext,
  canEditInApp,
  t,
  onOpened
}: {
  path: string
  fileLinkContext: NativeChatFileLinkContext
  canEditInApp: boolean
  t: Translate
  onOpened: () => void
}): NativeChatAttachmentPreviewMenuAction[] {
  const href = createNativeChatFileHref(path, 'literal')
  const linkActions = nativeChatLinkActions(href, fileLinkContext, t)
  if (!linkActions) {
    return []
  }

  const actions: NativeChatAttachmentPreviewMenuAction[] = []
  const orcaLabel = t(
    'components.native-chat.textAttachmentPreview.openInOrcaBrowser',
    'Open in Orca browser'
  )
  const systemLabel = t(
    'components.native-chat.textAttachmentPreview.openInSystemBrowser',
    'Open in system browser'
  )
  const editorLabel = t(
    'components.native-chat.textAttachmentPreview.openInEditor',
    'Open in editor'
  )

  if (isHtmlFilePath(path)) {
    // Local HTML builds primary/alternate via buildHttpLinkActions(localHtmlFileDestinations()).
    if (linkActions.primary.external !== undefined) {
      for (const entry of [linkActions.primary, linkActions.alternate]) {
        if (!entry) {
          continue
        }
        actions.push({
          id: entry.external ? 'system-browser' : 'orca-browser',
          label: entry.external ? systemLabel : orcaLabel,
          onSelect: () => {
            void entry.run()
            onOpened()
          }
        })
      }
    } else {
      const state = useAppStore.getState()
      const canOpenInOrca = canShowWorkspaceFileBrowserAction(
        state,
        fileLinkContext.worktreeId,
        path
      )
      const canOpenInSystem = Boolean(linkActions.alternate) && !isWebClientLocation()
      const sourceOwner = resolveNativeChatHttpLinkSourceOwner(state, fileLinkContext.worktreeId)
      const destinations = httpLinkActionDestinationsFor(
        state.settings,
        sourceOwner,
        canOpenInOrca,
        undefined,
        fileLinkContext.worktreeId
      )
      const ordered: HttpLinkDestination[] = [
        destinations.primary,
        ...(destinations.alternate ? [destinations.alternate] : [])
      ]
      for (const destination of ordered) {
        if (destination === 'orca' && canOpenInOrca) {
          actions.push({
            id: 'orca-browser',
            label: orcaLabel,
            onSelect: () => {
              void linkActions.primary.run()
              onOpened()
            }
          })
        } else if (destination === 'system' && canOpenInSystem && linkActions.alternate) {
          const systemAction = linkActions.alternate
          actions.push({
            id: 'system-browser',
            label: systemLabel,
            onSelect: () => {
              void systemAction.run()
              onOpened()
            }
          })
        }
      }
    }

    if (canEditInApp) {
      const target = resolveNativeChatFileLink(href, fileLinkContext)
      if (target) {
        actions.push({
          id: 'editor',
          label: editorLabel,
          onSelect: () => {
            openDetectedFilePath(target.absolutePath, target.line, target.column, {
              ...nativeChatFileOpenDeps(target, fileLinkContext),
              explicitDestination: 'editor'
            })
            onOpened()
          }
        })
      }
    }
    return actions
  }

  if (canEditInApp) {
    actions.push({
      id: 'editor',
      label: editorLabel,
      onSelect: () => {
        void linkActions.primary.run()
        onOpened()
      }
    })
  }
  return actions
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
}): NativeChatAttachmentPreviewMenu {
  const t = useTranslate()
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const fileOpen = useNativeChatFileOpen()
  const effectiveTarget =
    target ?? runtimeContext?.target ?? imageOwner?.runtimeContext?.target ?? null
  const fileLinkContext = useMemo<NativeChatFileLinkContext | null>(
    () =>
      nativeChatImageFileLinkContext(imageOwner) ??
      imageOwner?.fileLinkContext ??
      (runtimeContext?.worktreeId && runtimeContext.worktreePath
        ? {
            worktreeId: runtimeContext.worktreeId,
            worktreePath: runtimeContext.worktreePath,
            runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeContext.target)
          }
        : fileOpen && effectiveTarget
          ? {
              worktreeId: fileOpen.worktreeId,
              worktreePath: fileOpen.worktreePath,
              runtimeEnvironmentId: runtimeTargetEnvironmentId(effectiveTarget)
            }
          : null),
    [effectiveTarget, fileOpen, imageOwner, runtimeContext]
  )

  const hasMenu =
    !isUnsavedPaste &&
    isAbsoluteChatPath(path) &&
    Boolean(fileLinkContext) &&
    Boolean(effectiveTarget) &&
    (canEditInApp || isHtmlFilePath(path))

  const getActions = useCallback(
    () =>
      hasMenu && fileLinkContext
        ? buildPreviewMenuActions({ path, fileLinkContext, canEditInApp, t, onOpened })
        : [],
    [canEditInApp, fileLinkContext, hasMenu, onOpened, path, t]
  )

  return { hasMenu, getActions }
}
