import { useCallback, useContext, useMemo } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isHtmlFilePath } from '@/lib/files/open/local-html-file-destinations'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import {
  getTerminalFileContext,
  shouldOpenTerminalFileWithSystemDefault
} from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { isAbsoluteChatPath } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { createNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  resolveNativeChatFileLink,
  type NativeChatResolvedFileLink
} from '../../links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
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
  id: 'orca-browser' | 'system-browser' | 'editor' | 'default-app'
  label: string
  onSelect: () => void
}

export type NativeChatAttachmentPreviewMenu = {
  hasMenu: boolean
  getActions: () => NativeChatAttachmentPreviewMenuAction[]
}

function buildPreviewMenuActions({
  path,
  href,
  target,
  fileLinkContext,
  canEditInApp,
  canOpenDefaultApp,
  t,
  onOpened
}: {
  path: string
  href: string
  target: NativeChatResolvedFileLink
  fileLinkContext: NativeChatFileLinkContext
  canEditInApp: boolean
  canOpenDefaultApp: boolean
  t: Translate
  onOpened: () => void
}): NativeChatAttachmentPreviewMenuAction[] {
  const linkActions = nativeChatLinkActions(href, fileLinkContext, t)
  if (!linkActions) {
    return []
  }

  const actions: NativeChatAttachmentPreviewMenuAction[] = []
  const editorLabel = t(
    'components.native-chat.textAttachmentPreview.openInEditor',
    'Open in editor'
  )

  if (isHtmlFilePath(path)) {
    const fileContext = getTerminalFileContext(
      fileLinkContext.worktreeId,
      fileLinkContext.worktreePath,
      fileLinkContext.runtimeEnvironmentId
    )
    if (shouldOpenTerminalFileWithSystemDefault(fileContext)) {
      const orcaLabel = t(
        'components.native-chat.textAttachmentPreview.openInOrcaBrowser',
        'Open in Orca browser'
      )
      const systemLabel = t(
        'components.native-chat.textAttachmentPreview.openInSystemBrowser',
        'Open in system browser'
      )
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
      // Remote HTML keeps nativeChatLinkActions' own labels and order as returned.
      actions.push({
        id: 'orca-browser',
        label: linkActions.primary.label,
        onSelect: () => {
          void linkActions.primary.run()
          onOpened()
        }
      })
      if (linkActions.alternate) {
        const alternate = linkActions.alternate
        actions.push({
          id: 'system-browser',
          label: alternate.label,
          onSelect: () => {
            void alternate.run()
            onOpened()
          }
        })
      }
    }

    if (canEditInApp) {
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
    return actions
  }

  // Why: a paired web client has no local disk, and an SSH host refuses paths outside its worktree, so the download-first open fails there.
  if (linkActions.alternate && canOpenDefaultApp) {
    const alternate = linkActions.alternate
    actions.push({
      id: 'default-app',
      label: alternate.label,
      onSelect: () => {
        void alternate.run()
        onOpened()
      }
    })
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
  isClientFile = false,
  canEditInApp = true,
  target,
  runtimeContext,
  onOpened
}: {
  path: string
  isUnsavedPaste?: boolean
  isClientFile?: boolean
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
  const href = useMemo(() => createNativeChatFileHref(path, 'literal'), [path])
  const resolvedTarget = useMemo(
    () =>
      !isUnsavedPaste && !isClientFile && isAbsoluteChatPath(path) && fileLinkContext
        ? resolveNativeChatFileLink(href, fileLinkContext)
        : null,
    [fileLinkContext, href, isClientFile, isUnsavedPaste, path]
  )

  // Non-HTML files get a default-app action (Office/archives have no in-app preview at all).
  const terminalFileContext = fileLinkContext
    ? getTerminalFileContext(
        fileLinkContext.worktreeId,
        fileLinkContext.worktreePath,
        fileLinkContext.runtimeEnvironmentId
      )
    : null
  // Why: an SSH host rejects paths outside the worktree, which is where stored attachments live.
  const defaultAppReachable =
    terminalFileContext !== null &&
    terminalFileContext.sourceHostResolved &&
    !(
      terminalFileContext.connectionId &&
      getRelativePathInsideWorktree(fileLinkContext?.worktreePath, path) === null
    )
  const canOpenDefaultApp =
    resolvedTarget !== null &&
    fileLinkContext !== null &&
    !isPairedWebClientWindow() &&
    !isHtmlFilePath(path) &&
    defaultAppReachable
  const hasMenu =
    Boolean(resolvedTarget) &&
    Boolean(effectiveTarget) &&
    (canEditInApp || isHtmlFilePath(path) || canOpenDefaultApp)

  const getActions = useCallback(
    () =>
      hasMenu && fileLinkContext && resolvedTarget
        ? buildPreviewMenuActions({
            path,
            href,
            target: resolvedTarget,
            fileLinkContext,
            canEditInApp,
            canOpenDefaultApp,
            t,
            onOpened
          })
        : [],
    [
      canEditInApp,
      canOpenDefaultApp,
      fileLinkContext,
      hasMenu,
      href,
      onOpened,
      path,
      resolvedTarget,
      t
    ]
  )

  return { hasMenu, getActions }
}
