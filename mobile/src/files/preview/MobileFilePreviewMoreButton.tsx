import { useCallback, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import type { HostInstance } from 'react-native'
import { Copy, FileText, Link, MoreHorizontal, Share } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import type { MobileFilePreviewRouteParams } from './mobile-file-preview-route'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import { useMobileDocumentArtifactShare } from '../sharing/use-mobile-document-artifact-share'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import { useWorkspaceOnPairedHost } from '../../navigation/workspace-execution-host'
import type { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'
import { sourceFileOpenRun } from '../session-documents/mobile-source-file-open-operations'
import { selectOpenedSessionFileTab } from '../../source-control/review/diff-state/select-opened-session-file-tab'
import { interpretOrThrowRefusalMessage } from '../../transport/rpc/rpc-refusal-message'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'

type Props = {
  params: MobileFilePreviewRouteParams
  client: (MobileFilePreviewRpcSender & Parameters<typeof selectOpenedSessionFileTab>[0]) | null
  source: MobileFilePreviewSource | null
  /** What Copy path copies: the workspace-relative path, or an artifact's absolute one. */
  path: string
  name: string
  preview: MobileFilePreviewResult
  /** While editing, Copy takes the draft. */
  draft: string | null
  /** Edits not saved yet: the session would open the file without them. */
  unsaved: boolean
  sharing: ReturnType<typeof useMobileFileExplorerShare>
  showToast: (message: string) => void
}

type Options = Omit<Props, 'source' | 'preview' | 'draft'> & {
  /** Set for a workspace file; artifacts and chat files have no session tab. */
  worktreeId: string | undefined
  /** A host file outside the workspace (a chat or terminal link): shared through its grant. */
  granted: { worktreeId: string; absolutePath: string; grantId: string } | undefined
  /** The text on screen, or null when nothing textual is loaded. */
  text: string | null
  truncated: boolean
}

/** A file preview's ⋯: copy it, copy its path, share it, or open it as a tab in the session. */
export function MobileFilePreviewMoreButton({ source, preview, draft, ...props }: Props) {
  const t = useMobileTranslation()
  const moreRef = useRef<HostInstance>(null)
  const [open, setOpen] = useState(false)
  const loaded = preview.status === 'ready' && 'content' in preview ? preview : null
  const artifact = useMobileDocumentArtifactShare({
    scope: JSON.stringify([
      props.params.hostId,
      props.params.executionHost,
      props.params.worktreeId,
      props.path
    ]),
    worktreeId: props.params.worktreeId,
    executionHostId: props.params.executionHost,
    path: props.params.absolutePath || props.path,
    name: props.name,
    content: draft ?? loaded?.content ?? null,
    truncated: draft === null && loaded?.truncated === true,
    client: props.client,
    showToast: props.showToast
  })
  const actions = useMobileFilePreviewActions({
    ...props,
    worktreeId: source?.source === 'worktree' ? source.worktreeId : undefined,
    granted:
      source?.source === 'terminalArtifact'
        ? {
            worktreeId: source.worktreeId,
            absolutePath: source.absolutePath,
            grantId: source.grantId
          }
        : undefined,
    text: draft ?? loaded?.content ?? null,
    truncated: draft === null && loaded?.truncated === true
  })
  return (
    <>
      <NavBarButton
        ref={moreRef}
        icon={MoreHorizontal}
        onPress={() => setOpen(true)}
        active={open}
        accessibilityLabel={t('files.filePreviewScreen.fileActions', 'More file actions')}
      />
      <PullDownMenu
        visible={open}
        anchorRef={moreRef}
        groups={[[...actions, ...(artifact.action ? [artifact.action] : [])]]}
        onClose={() => setOpen(false)}
      />
      {artifact.sheet}
    </>
  )
}

function useMobileFilePreviewActions(options: Options): ActionSheetAction[] {
  const t = useMobileTranslation()
  // Hand the session route to the shell, as the diff screen's Open in session does.
  const router = useWorkspaceRouteHandoff()
  const clipboard = useClipboardWriter()
  const onPairedHost = useWorkspaceOnPairedHost()
  const { worktreeId, granted, path, name, text, truncated, showToast, client, sharing } = options
  const canShare = sharing && (worktreeId || (granted && sharing.canShareGrantedFiles))
  // The open in flight. Leaving or covering the preview (the stack keeps it mounted under a pushed
  // file) drops it, so a late reply neither switches the session's tab nor navigates.
  const attemptRef = useRef<object | null>(null)
  useFocusEffect(
    useCallback(
      () => () => {
        attemptRef.current = null
      },
      []
    )
  )

  // Copy is silent; only a failure buzzes.
  const copy = (value: string, copied: string) => {
    void clipboard.writeText(value).then(
      () => showToast(copied),
      () => {
        triggerError()
        showToast(t('components.sourceCopyButton.couldNotCopy', "Couldn't copy"))
      }
    )
  }

  const openInSession = async () => {
    if (!client || !worktreeId || attemptRef.current) {
      return
    }
    const attempt = {}
    attemptRef.current = attempt
    const isCurrent = () => attemptRef.current === attempt
    triggerSelection()
    const fallback = t('session.useDiffReviewInteractions.openFailed', 'Unable to open in session')
    try {
      const response = await sourceFileOpenRun.request(client, {
        worktree: `id:${worktreeId}`,
        relativePath: path
      })
      interpretOrThrowRefusalMessage(() => sourceFileOpenRun.interpret(response), fallback)
      // Best effort: the session still opens on its previous tab if picking the new one fails.
      await selectOpenedSessionFileTab(
        client,
        { worktreeId, relativePath: path, diffSource: null },
        isCurrent
      ).catch(() => {})
      if (isCurrent()) {
        const { hostId, worktreeName } = options.params
        const query = worktreeName
          ? `?${new URLSearchParams({ name: worktreeName }).toString()}`
          : ''
        router.replace(
          `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}${query}`
        )
      }
    } catch (error) {
      if (!isCurrent()) {
        return
      }
      triggerError()
      showToast(error instanceof Error && error.message ? error.message : fallback)
    } finally {
      if (isCurrent()) {
        attemptRef.current = null
      }
    }
  }

  return [
    {
      id: 'copy',
      label: truncated
        ? t('components.sourceCopyButton.copyLoaded', 'Copy loaded')
        : t('common.copy', 'Copy'),
      icon: Copy,
      disabled: text === null || text.length === 0,
      onPress: () => text && copy(text, t('common.copied', 'Copied'))
    },
    {
      id: 'copyPath',
      label: t('session.sheets.copyPath', 'Copy path'),
      icon: Link,
      disabled: path.length === 0,
      onPress: () => copy(path, t('session.useMarkdownActions.pathCopied', 'Path copied'))
    },
    ...(canShare
      ? [
          {
            id: 'share',
            label: t('files.documentSharing.shareFile', 'Share / Save to device'),
            disabled: options.unsaved,
            hint: options.unsaved
              ? t('files.filePreviewActions.saveFirst', 'Save your changes first')
              : undefined,
            icon: Share,
            loading: sharing.sharing !== null,
            // The share sheet opens over the page; the menu goes first, as iOS can't stack them.
            closeBeforePress: true,
            onPress: () => sharing.share({ name, relativePath: path }, () => {}, granted)
          }
        ]
      : []),
    ...(onPairedHost && worktreeId && client
      ? [
          {
            id: 'openInSession',
            label: t('files.filePreviewActions.openInSession', 'Open in session'),
            icon: FileText,
            // The session opens what's on disk, so unsaved edits would be left behind.
            disabled: options.unsaved,
            hint: options.unsaved
              ? t('files.filePreviewActions.saveFirst', 'Save your changes first')
              : undefined,
            onPress: () => void openInSession()
          }
        ]
      : [])
  ]
}
