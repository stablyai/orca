import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import {
  buildWorkspaceFileContextForFile,
  canClientOsOpenWorkspaceFile
} from '@/runtime/files/workspace-file-host-routing'
import { isRemoteRuntimeFileOperation } from '@/runtime/files/runtime-file-routing'
import {
  acquireTerminalArtifactGrant,
  pinTerminalArtifactGrantTarget,
  type TerminalArtifactGrantTarget
} from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import { useAppStore } from '@/store'
import { downloadAndOpenRemoteTerminalFile } from '@/components/terminal-pane/links/files/terminal-remote-file-download-open'

export type DocPreviewDocument = {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null
  /** File-level SSH owner; takes precedence over workspace ownership for external opens. */
  externalSshTargetId: string | null
}

/** Open a separate source tab so the rendered preview stays in place. */
export function openDocPreviewSource(document: DocPreviewDocument): void {
  useAppStore.getState().openFile({
    filePath: document.filePath,
    relativePath: document.relativePath,
    worktreeId: document.worktreeId,
    // Detect the source language independently; the preview pins its own language to HTML.
    language: detectLanguage(document.filePath),
    runtimeEnvironmentId: document.runtimeEnvironmentId,
    ...(document.externalSshTargetId ? { externalSshTargetId: document.externalSshTargetId } : {}),
    mode: 'edit'
  })
}

/** Download remote documents before asking the client OS to open them. */
export function openDocPreviewExternally(document: DocPreviewDocument): void {
  const state = useAppStore.getState()
  const worktreeRoot = state.getKnownWorktreeById(document.worktreeId)?.path ?? null
  // Resolve per-file ownership: folder workspaces may span hosts, and unresolved workspace ownership could open a same-named local file.
  // A file-level SSH target outranks the workspace owner, matching how the editor header resolves Reveal.
  const externalSshTargetId = document.externalSshTargetId?.trim() || null
  const connectionId =
    externalSshTargetId ??
    getConnectionIdForFileFromState(state, document.worktreeId, document.filePath)
  // Resolve the owner used by the grant; restored tabs may still carry null from before ownership was known.
  const runtimeEnvironmentId =
    runtimeEnvironmentIdOrLocalUnlessTwin(state, document.worktreeId) ??
    document.runtimeEnvironmentId
  const fileContext = {
    ...buildWorkspaceFileContextForFile(
      document.worktreeId,
      worktreeRoot ?? '',
      document.filePath,
      runtimeEnvironmentId
    ),
    ...(connectionId ? { connectionId } : {}),
    ...(externalSshTargetId ? { expectedExternalSshTargetId: externalSshTargetId } : {})
  }
  // Prove local ownership before OS-open; the shared predicate alone treats unknown owners/roots and paths outside runtime roots as local.
  const ownedByThisMachine =
    connectionId === null &&
    runtimeEnvironmentId === null &&
    worktreeRoot !== null &&
    // Why: a twin reads as "no server", which is not proof this machine holds the file.
    !isTwinWorkspace(state, document.worktreeId)
  if (ownedByThisMachine && canClientOsOpenWorkspaceFile(fileContext)) {
    void window.api.shell
      .openFilePath(document.filePath, LOCAL_EXECUTION_HOST_ID)
      .then((opened) => {
        if (opened === false) {
          toast.error(
            translate(
              'auto.components.terminal.pane.TerminalLinkActionPopover.openFailed',
              "Failed to open '{{value0}}'.",
              { value0: basename(document.filePath) || document.relativePath }
            )
          )
        }
      })
    return
  }
  // Refuse unresolved ownership: the download fallback could otherwise read this machine’s unrelated same-named file after its remote owner disappears.
  if (connectionId == null && runtimeEnvironmentId === null) {
    toast.error(
      translate(
        'auto.components.editor.HtmlDocPreview.openExternallyUnknownHostError',
        "Can't open '{{value0}}': the host that owns it is no longer known.",
        { value0: document.relativePath }
      )
    )
    return
  }
  // Outside-workspace runtime files (e.g. bot attachments) require a host-issued artifact grant before download.
  if (
    fileContext.target.kind === 'environment' &&
    fileContext.worktreeId &&
    !isRemoteRuntimeFileOperation(fileContext, document.filePath)
  ) {
    // The grant request asks the host, and a stopped WSL distro must not be asked: asking could boot it.
    if (refuseStoppedWslHostFile(fileContext, document.filePath, true)) {
      return
    }
    // Pin before the first await so a same-id re-pair cannot open another host's file.
    const grantTarget: TerminalArtifactGrantTarget = pinTerminalArtifactGrantTarget({
      target: fileContext.target,
      worktreeId: fileContext.worktreeId,
      absolutePath: document.filePath
    })
    const pinnedContext = {
      ...fileContext,
      expectedEnvironmentPairingRevision: grantTarget.expectedEnvironmentPairingRevision
    }
    const fallbackMessage = translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.downloadOpenFailed',
      "Failed to download '{{value0}}'.",
      { value0: basename(document.filePath) || document.relativePath }
    )
    void (async () => {
      try {
        const granted = await acquireTerminalArtifactGrant(grantTarget)
        if (!granted) {
          toast.error(fallbackMessage)
          return
        }
        const handled = await downloadAndOpenRemoteTerminalFile(
          pinnedContext,
          granted.absolutePath,
          { grant: { terminalArtifactGrantId: granted.grantId } }
        )
        if (!handled) {
          toast.error(fallbackMessage)
        }
      } catch (error) {
        toast.error(extractIpcErrorMessage(error, fallbackMessage))
      }
    })()
    return
  }
  void downloadAndOpenRemoteTerminalFile(fileContext, document.filePath)
}
