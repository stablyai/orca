import {
  downloadAndOpenRemoteTerminalFile,
  downloadRemoteTerminalFile,
  downloadRemoteTerminalFolder
} from './terminal-remote-file-download-open'
import { useAppStore } from '@/store/index'
import {
  activateAndRevealWorkspace,
  activateAndRevealWorktree
} from '@/lib/workspace/activation/worktree-activation'
import {
  resolveKnownWorktreeRootPathLink,
  terminalFileSourceHost
} from './terminal-worktree-path-link'
import {
  getTerminalFileContext,
  mapTerminalFilePath,
  shouldOpenTerminalFileWithSystemDefault,
  terminalLinkWslDistro
} from '../../host-files/terminal-file-path-mapping'
import {
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { HostWorkspaceFile } from '@/lib/files/open/terminal-host-workspace-file'
import { captureEditorOpenLinkIntent } from '@/store/slices/editor/tabs/editor-open-target-group'
import { beginLinkOpenRequest as reserveDetectedFilePathOpenTurn } from '@/lib/links/link-open-request'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'
import { localFilePreviewUrl } from '@/lib/browser/documents/file-preview'
import { refuseOpenInGroupRequest } from '@/lib/files/open/terminal-file-open-in-group-toast'
import { isExplicitEditorScopeKept, openLinkedFileInEditor } from './terminal-file-link-editor-open'
import { resolveLinkedFileEditorTarget } from '../../host-files/terminal-file-editor-target'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { htmlPageDestination, isHtmlFilePath } from '@/lib/files/open/local-html-file-destinations'
import { openDetectedFolder } from './terminal-folder-open'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import {
  refuseUnresolvedTerminalHost,
  reportTerminalFileOpenError,
  resolveOrStatTerminalFile,
  routeFileOpenToOwnerWindow,
  statConfinedFile,
  type ResolvedTerminalOpenState,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'

async function openSystemFile(
  filePath: string,
  line: number | null,
  column: number | null,
  htmlHash: string | undefined,
  isCurrentRequest: () => boolean
): Promise<boolean> {
  if (htmlHash) {
    const url = localFilePreviewUrl(filePath, htmlHash)
    const result = await window.api.shell.openFileUri(url, LOCAL_EXECUTION_HOST_ID)
    // Failed page launches fall back to Orca with the fragment. Text keeps the usual editor route.
    if (!isCurrentRequest()) {
      return true
    }
    if (result !== 'open-in-editor') {
      return result !== 'failed'
    }
  }
  const location = line === null ? undefined : { line, column: column ?? undefined }
  return window.api.shell.openFilePath(filePath, LOCAL_EXECUTION_HOST_ID, location)
}

export function openDetectedFilePath(
  filePath: string,
  line: number | null,
  column: number | null,
  deps: TerminalFileOpenDeps
): void {
  const { runtimeEnvironmentId } = deps
  const openWithSystemDefault = deps.openWithSystemDefault === true || deps.downloadOnly === true
  let { worktreeId, worktreePath } = deps
  let mappedFilePath = mapTerminalFilePath(
    filePath,
    worktreePath,
    terminalLinkWslDistro(deps.wslDistro, runtimeEnvironmentId)
  )
  const isCurrentRequest = reserveDetectedFilePathOpenTurn()
  const explicitGroupRequest =
    deps.openInSourceGroup === true || deps.openInSourceGroupSurface !== undefined
  // Why: capture at activation; focus may move while the host resolves the path.
  const linkIntent = captureEditorOpenLinkIntent(
    useAppStore.getState(),
    deps.worktreeId,
    deps.sourceTabId,
    { explicitSourceGroup: explicitGroupRequest }
  )
  const refuseExplicitNonEditorRoute = (): boolean =>
    refuseOpenInGroupRequest(mappedFilePath, explicitGroupRequest, isCurrentRequest)
  const explicitBrowser = deps.explicitDestination === 'orca-browser'
  const explicitEditor = deps.explicitDestination === 'editor'
  const linkContext = deps.sourceTabId ? { linkIntent, isCurrentRequest } : undefined
  const reportBrowserOpenFailure = (): void => {
    if (isCurrentRequest()) {
      deps.onBrowserOpenFailure?.()
    }
  }
  if (explicitGroupRequest && !linkIntent) {
    refuseExplicitNonEditorRoute()
    return
  }

  void (async () => {
    let statResult
    let fileContext = getTerminalFileContext(worktreeId, worktreePath, runtimeEnvironmentId)
    const sourceFileHostId =
      terminalFileSourceHost(useAppStore.getState(), fileContext) ??
      getConnectionExecutionHostId(fileContext.connectionId)
    const sourceRuntimeOwnerId = runtimeTargetEnvironmentId(fileContext.target)
    let hostWorkspaceFile: HostWorkspaceFile | null = null
    let hostGrant: ResolvedTerminalOpenState['hostGrant'] = null
    let clientLocal = false
    if (refuseUnresolvedTerminalHost(fileContext, deps, refuseExplicitNonEditorRoute)) {
      return
    }
    if (!openWithSystemDefault && !deps.confineTo) {
      const worktreeRootLink = resolveKnownWorktreeRootPathLink(
        mappedFilePath,
        useAppStore.getState(),
        fileContext
      )
      if (worktreeRootLink) {
        if (refuseExplicitNonEditorRoute()) {
          return
        }
        // Switch root workspace for SSH/runtime paths without local auth/stat; coalesce provider and fallback clicks.
        await Promise.resolve()
        if (!isCurrentRequest()) {
          return
        }
        activateAndRevealWorktree(worktreeRootLink.id, {
          executionHostId: worktreeRootLink.executionHostId
        })
        return
      }
    }

    // Every route below asks the link's host; a distro last seen stopped is not asked. Only a
    // click that reports failures says so: a bare dotted word (`console.log`) claims no file.
    if (refuseStoppedWslHostFile(fileContext, mappedFilePath, Boolean(deps.onOpenFailure))) {
      return
    }
    if (deps.wakeHost) {
      await deps.wakeHost()
    }
    if (deps.confineTo) {
      statResult = await statConfinedFile(deps.confineTo, mappedFilePath, isCurrentRequest, deps)
      if (!statResult) {
        return
      }
    } else {
      try {
        const resolved = await resolveOrStatTerminalFile(
          fileContext,
          worktreeId,
          worktreePath,
          mappedFilePath,
          deps,
          openWithSystemDefault,
          isCurrentRequest
        )
        if (!resolved) {
          return
        }
        ;({
          worktreeId,
          worktreePath,
          mappedFilePath,
          fileContext,
          hostWorkspaceFile,
          hostGrant,
          clientLocal,
          statResult
        } = resolved)
      } catch (error) {
        reportTerminalFileOpenError(error, isCurrentRequest, deps, fileContext, mappedFilePath)
        return
      }
    }

    if (!isCurrentRequest()) {
      return
    }

    const canOpenWithSystemDefault = shouldOpenTerminalFileWithSystemDefault(fileContext)
    if (explicitGroupRequest && openWithSystemDefault) {
      refuseExplicitNonEditorRoute()
      return
    }
    // Why: download-only never opens or reveals the path, even one that turned out to be on this computer.
    if (deps.downloadOnly) {
      await (statResult.isDirectory
        ? downloadRemoteTerminalFolder(fileContext, mappedFilePath)
        : downloadRemoteTerminalFile(fileContext, mappedFilePath, hostGrant))
      return
    }
    // Remote hints promise Orca before resolution; explicit group requests must reach HTML branch to be refused.
    const pageDestination = htmlPageDestination(mappedFilePath, deps, {
      systemDefault: canOpenWithSystemDefault && !clientLocal && hostGrant === null,
      explicitGroupRequest,
      openWithSystemDefault
    })
    const opensWithSystemDefault = pageDestination
      ? pageDestination === 'system'
      : openWithSystemDefault
    // Why folders skip this: the folder branch opens them with the OS too, and reports a failed open.
    if (opensWithSystemDefault && canOpenWithSystemDefault && !statResult.isDirectory) {
      const hash = pageDestination === 'system' ? deps.htmlHash : undefined
      if (
        (await openSystemFile(mappedFilePath, line, column, hash, isCurrentRequest)) ||
        !isCurrentRequest()
      ) {
        return
      }
    }

    if (statResult.isDirectory) {
      if (refuseExplicitNonEditorRoute()) {
        return
      }
      await openDetectedFolder({
        folderPath: mappedFilePath,
        worktreeId,
        worktreePath,
        hostWorkspaceFile,
        sourceHostId: sourceFileHostId,
        runtimeEnvironmentId,
        openWithSystemDefault: openWithSystemDefault || clientLocal,
        canOpenWithSystemDefault,
        isCurrentRequest,
        onFailure: (failure) => {
          // Why: the OS open is awaited, so a newer click may own the toast by now.
          if (isCurrentRequest()) {
            deps.onOpenFailure?.(failure)
          }
        }
      })
      return
    }

    // Shift+Cmd/Ctrl must match popover’s Download & open with default app; OS cannot directly launch remote paths.
    if (openWithSystemDefault && !canOpenWithSystemDefault) {
      const download = { grant: hostGrant, isCurrent: isCurrentRequest }
      if (await downloadAndOpenRemoteTerminalFile(fileContext, mappedFilePath, download)) {
        return
      }
    }

    // A bot's file opens in the window that shows its workspace; that window re-resolves it.
    const ownerOpen = { worktreeId, filePath, line, column, pageDestination, isCurrentRequest }
    if (routeFileOpenToOwnerWindow(deps, ownerOpen)) {
      return
    }

    // Route local HTML to Orca browser, including system-browser opens OS could not launch.
    // Why: a read-only grant comes from a host that re-grants only to the printing terminal, so preview reads would fail.
    // An explicit editor open skips the page route, so an HTML file really opens as source.
    if (!explicitEditor && isHtmlFilePath(mappedFilePath) && !hostGrant?.readOnly) {
      if (deps.openInSourceGroup) {
        refuseExplicitNonEditorRoute()
        return
      }
      const fileExecutionHostId = hostWorkspaceFile?.executionHostId ?? sourceFileHostId
      if (
        openTerminalHtmlFileInBrowser({
          filePath: mappedFilePath,
          htmlHash: deps.htmlHash,
          worktreeId,
          placementWorkspaceId: deps.worktreeId,
          clientLocal,
          canOpenWithSystemDefault,
          ...(linkContext && !clientLocal ? { fileExecutionHostId } : {}),
          linkContext,
          ...(explicitGroupRequest
            ? { refuseOpenInSourceGroup: refuseExplicitNonEditorRoute }
            : {}),
          ...(explicitBrowser ? { onBrowserOpenFailure: reportBrowserOpenFailure } : {})
        })
      ) {
        return
      }
    }

    if (explicitBrowser) {
      // The action promised the Orca Browser; opening the editor instead would hide that it failed.
      reportBrowserOpenFailure()
      return
    }

    if (deps.openInSourceGroupSurface === 'browser') {
      refuseExplicitNonEditorRoute()
      return
    }

    const {
      worktreeId: targetWorktreeId,
      executionHostId: targetExecutionHostId,
      relativePath
    } = resolveLinkedFileEditorTarget({
      filePath: mappedFilePath,
      worktreeId,
      worktreePath,
      fileContext,
      sourceRuntimeOwnerId,
      hostExecutionHostId: hostWorkspaceFile?.executionHostId,
      granted: hostGrant !== null,
      escapesWorktree: statResult.escapesWorktree
    })

    if (
      explicitGroupRequest &&
      !isExplicitEditorScopeKept(linkIntent, targetWorktreeId, targetExecutionHostId, clientLocal)
    ) {
      // Why: refuse before activating the destination or touching editor state.
      refuseExplicitNonEditorRoute()
      return
    }

    if (targetWorktreeId) {
      // Route by workspace shape and resolved host: folder keys are valid and worktree ids can repeat across hosts.
      activateAndRevealWorkspace(targetWorktreeId, {
        providesInitialSurface: true,
        executionHostId: targetExecutionHostId
      })
    }

    const opened = await openLinkedFileInEditor(
      {
        filePath: mappedFilePath,
        relativePath,
        worktreeId: targetWorktreeId || '',
        runtimeEnvironmentId: clientLocal ? null : runtimeEnvironmentId,
        // Why: a tab's owner must match its workspace's to be editable; this one is this computer's.
        ...(clientLocal && targetWorktreeId === worktreeId ? { readOnly: true } : {}),
        ...hostGrant,
        // Retain SSH owner or restored absolute remote paths become indistinguishable from client-local external files.
        ...(relativePath === filePath &&
        fileContext.target.kind === 'local' &&
        fileContext.connectionId
          ? { externalSshTargetId: fileContext.connectionId }
          : {})
      },
      linkIntent,
      { line, column },
      isCurrentRequest
    )
    if (opened === null) {
      refuseExplicitNonEditorRoute()
    }
  })()
}
