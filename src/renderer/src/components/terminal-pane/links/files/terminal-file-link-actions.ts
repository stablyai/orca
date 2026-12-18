import {
  buildHttpLinkActions,
  httpLinkDestinationLabel
} from '@/lib/browser/navigation/http-link-destinations'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  reportTerminalFileOpenError,
  statConfinedFile,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'
import { openDetectedFilePath } from './terminal-file-open-routing'
import {
  getTerminalFileContext,
  getTerminalFileSystemOpenOwnerHostId,
  mapTerminalFilePath,
  shouldOpenTerminalFileWithSystemDefault,
  terminalLinkWslDistro
} from '../../host-files/terminal-file-path-mapping'
import { resolveHostWorkspaceFile } from '../../host-files/terminal-host-workspace-file'
import { isHtmlFilePath, localHtmlFileDestinations } from './local-html-file-destinations'
import { isTerminalLinkDirectActivation } from '../gestures/terminal-link-activation'
import { requestTerminalLinkAction } from '../terminal-link-action-request'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'
import { translate } from '@/i18n/i18n'
import {
  getRevealInFileManagerLabel,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import '@/store/slices/editor/tabs/editor-open-target-group'
import { canOpenLinkInSourceGroup } from '@/lib/links/placement/link-open-intent'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { isSshWorkspaceGrantRefusal } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import type { FileOpenFailure } from './terminal-file-open-failure'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { Translate } from '@/i18n/use-translate'

export type TerminalFileLinkActionDeps = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  wslDistro?: string | null
  /** The paired-server terminal that printed the link; lets its host grant a file outside workspaces. */
  terminalHandle?: string | null
  /** Original relative link text so paired servers resolve against live terminal cwd first. */
  relativeLinkPath?: string | null
  /** Pane cwd fallback sent to the host when live terminal cwd is unavailable. */
  relativeLinkCwd?: string | null
  /** Chat files belong to their host even when this computer has the same path. */
  hostFileOnly?: boolean
  onOpenFailure?: (failure: FileOpenFailure) => void
  /** The tab that owns the link; editor opens place themselves relative to its group. */
  sourceTabId?: string | null
  /** Chat menus leave out "Open in new tab"; Open file already places the file beside the chat. */
  omitOpenInNewTab?: boolean
  confineTo?: TerminalFileOpenDeps['confineTo']
  onContainmentRefused?: (reason: 'outside-worktree' | 'is-directory') => void
  openInOwnerWindow?: TerminalFileOpenDeps['openInOwnerWindow']
}

export type FileLinkActions = Pick<
  LinkActionRequest,
  'destination' | 'kind' | 'primary' | 'alternate' | 'secondaryActions'
>

export function handleTerminalFileLink(
  filePath: string,
  line: number | null,
  column: number | null,
  event: MouseEvent | undefined,
  deps: TerminalFileLinkActionDeps,
  actionContext?: TerminalLinkActionContext | null,
  actionDestination?: string
): boolean {
  if (isTerminalLinkDirectActivation(event)) {
    event?.preventDefault?.()
    openDetectedFilePath(filePath, line, column, {
      ...deps,
      openWithSystemDefault: Boolean(event?.shiftKey)
    })
    return true
  }
  const actions = buildFileLinkActions(filePath, line, column, deps, actionContext?.sourceOwner)
  return requestTerminalLinkAction(event, actionContext, {
    ...actions,
    destination: actionDestination ?? actions.destination,
    copyValue: actions.destination
  })
}

/** The file-link popover's rows (open in Orca, default app, reveal), shared by terminal and chat. */
export function buildFileLinkActions(
  filePath: string,
  line: number | null,
  column: number | null,
  deps: TerminalFileLinkActionDeps,
  sourceOwner: HttpLinkSourceOwner | undefined,
  t: Translate = translate,
  options?: { directoryHint?: boolean }
): FileLinkActions {
  const mappedPath = mapTerminalFilePath(
    filePath,
    deps.worktreePath,
    terminalLinkWslDistro(deps.wslDistro, deps.runtimeEnvironmentId)
  )
  const fileContext = getTerminalFileContext(
    deps.worktreeId,
    deps.worktreePath,
    deps.runtimeEnvironmentId
  )
  const worktreeRoot = deps.confineTo
    ? null
    : resolveKnownWorktreeRootPathLink(mappedPath, useAppStore.getState(), fileContext)
  const canOpenLocalClientFile = shouldOpenTerminalFileWithSystemDefault(fileContext)
  const systemOpenOwnerHostId = getTerminalFileSystemOpenOwnerHostId(fileContext)
  const canOpenWithSystemDefault = systemOpenOwnerHostId !== null
  // Hover is synchronous: avoid a stat per link, so only a trailing separator marks a folder.
  const looksLikeFolder = options?.directoryHint === true || /[/\\]$/.test(mappedPath)
  const isMac = navigator.userAgent.includes('Mac')

  // Remote default-app opens download first because the OS can only launch local files.
  const systemDefaultRow = !fileContext.sourceHostResolved
    ? null
    : worktreeRoot
      ? canOpenWithSystemDefault
        ? {
            label: isMac
              ? t(
                  'auto.components.terminal.pane.TerminalLinkActionPopover.openInFinder',
                  'Open in Finder'
                )
              : t(
                  'auto.components.terminal.pane.TerminalLinkActionPopover.openFolder',
                  'Open folder'
                ),
            run: () =>
              openDetectedFilePath(filePath, line, column, { ...deps, openWithSystemDefault: true })
          }
        : null
      : // Why: "Open folder" already opens it with the OS here, or reveals it remotely.
        looksLikeFolder
        ? null
        : canOpenWithSystemDefault
          ? {
              label: t(
                'auto.components.terminal.pane.TerminalLinkActionPopover.openWithDefaultApp',
                'Open with default app'
              ),
              run: () =>
                openDetectedFilePath(filePath, line, column, {
                  ...deps,
                  openWithSystemDefault: true
                })
            }
          : {
              label: t(
                'auto.components.terminal.pane.TerminalLinkActionPopover.downloadOpenWithDefaultApp',
                'Download & open with default app'
              ),
              // Why the open flow, not a direct download: a path the host disowns may be on this computer.
              run: () =>
                openDetectedFilePath(filePath, line, column, {
                  ...deps,
                  openWithSystemDefault: true
                })
            }
  // Why: a paired web client has no local disk to save into.
  const downloadRow =
    systemDefaultRow && !canOpenWithSystemDefault && !isPairedWebClientWindow()
      ? {
          label: t('auto.components.terminal.pane.TerminalLinkActionPopover.download', 'Download…'),
          run: () => openDetectedFilePath(filePath, line, column, { ...deps, downloadOnly: true })
        }
      : null
  // Omit remote reveal: rows have no disabled state and the file manager only shows local or Windows-reachable WSL files.
  const revealOwner =
    sourceOwner?.kind === 'local'
      ? LOCAL_EXECUTION_HOST_ID
      : sourceOwner?.kind === 'runtime' && sourceOwner.runtimeEnvironmentId.trim()
        ? toRuntimeExecutionHostId(sourceOwner.runtimeEnvironmentId.trim())
        : 'unresolved'
  const canReveal =
    !worktreeRoot &&
    revealOwner === systemOpenOwnerHostId &&
    !isRevealOrEditorOpenBlocked(revealOwner)
  // Why the shared reveal: it selects a folder (or a macOS .app bundle) in its parent, never opens it.
  const revealRow = canReveal
    ? {
        external: true,
        label: getRevealInFileManagerLabel(t),
        run: async () => {
          if (refuseStoppedWslHostFile(fileContext, mappedPath, true)) {
            return
          }
          const { confineTo, terminalHandle, relativeLinkPath } = deps
          if (
            confineTo &&
            !(await statConfinedFile(confineTo, mappedPath, beginLinkOpenRequest(), deps))
          ) {
            return
          }
          if (revealOwner === LOCAL_EXECUTION_HOST_ID) {
            return revealInFileManager(mappedPath, revealOwner)
          }
          const reportFailure =
            deps.onOpenFailure ?? ((failure) => showFileLinkOpenFailureToast(mappedPath, failure))
          const hostOptions = { terminalHandle, hostFileOnly: true, openWithSystemDefault: true }
          try {
            let resolved
            if (relativeLinkPath && deps.runtimeEnvironmentId && terminalHandle) {
              resolved = await resolveHostWorkspaceFile(fileContext, relativeLinkPath, {
                ...hostOptions,
                forceHostResolve: true,
                cwd: deps.relativeLinkCwd
              }).catch((liveError) => {
                if (isMissingRuntimePathError(liveError) || isSshWorkspaceGrantRefusal(liveError)) {
                  return null
                }
                throw liveError
              })
            }
            if (!resolved) {
              if (!/^~[\\/]/.test(mappedPath)) {
                return await revealInFileManager(mappedPath, revealOwner)
              }
              resolved = await resolveHostWorkspaceFile(fileContext, mappedPath, hostOptions)
            }
            if (resolved?.kind !== 'host' && resolved?.kind !== 'grant') {
              return reportFailure({ verdict: 'missing' })
            }
            await revealInFileManager(resolved.absolutePath, revealOwner)
          } catch (error) {
            const failureDeps = { onOpenFailure: reportFailure }
            reportTerminalFileOpenError(error, () => true, failureDeps, fileContext, mappedPath)
          }
        }
      }
    : null
  // Why: eligibility is unknown until the path resolves, so the row may still be refused then.
  const openInGroupRow =
    !deps.omitOpenInNewTab &&
    !worktreeRoot &&
    fileContext.sourceHostResolved &&
    canOpenLinkInSourceGroup(useAppStore.getState(), deps.worktreeId, deps.sourceTabId)
      ? {
          label: t(
            'auto.components.terminal.pane.TerminalLinkActionPopover.openInNewTab',
            'Open in new tab'
          ),
          run: () =>
            openDetectedFilePath(filePath, line, column, {
              ...deps,
              openInSourceGroupSurface: 'internal'
            })
        }
      : null
  const secondaryActions = [downloadRow, openInGroupRow, revealRow].filter((row) => row !== null)
  const canPreviewRemoteHtml =
    !worktreeRoot &&
    !canOpenLocalClientFile &&
    !looksLikeFolder &&
    isHtmlFilePath(mappedPath) &&
    canShowWorkspaceFileBrowserAction(useAppStore.getState(), deps.worktreeId, mappedPath)
  const rows =
    !worktreeRoot && canOpenLocalClientFile && isHtmlFilePath(mappedPath)
      ? buildHttpLinkActions(
          localHtmlFileDestinations(),
          (browserDestination) =>
            openDetectedFilePath(filePath, line, column, { ...deps, browserDestination }),
          undefined,
          t
        )
      : canPreviewRemoteHtml
        ? {
            primary: {
              external: false,
              label: httpLinkDestinationLabel('orca', t),
              run: () => openDetectedFilePath(filePath, line, column, deps)
            },
            ...(systemDefaultRow ? { alternate: systemDefaultRow } : {})
          }
        : {
            primary: {
              label: worktreeRoot
                ? t(
                    'auto.components.terminal.pane.TerminalLinkActionPopover.switchWorkspace',
                    'Switch workspace'
                  )
                : looksLikeFolder
                  ? t(
                      'auto.components.terminal.pane.TerminalLinkActionPopover.openFolder',
                      'Open folder'
                    )
                  : t(
                      'auto.components.terminal.pane.TerminalLinkActionPopover.openFile',
                      'Open file'
                    ),
              run: () => openDetectedFilePath(filePath, line, column, deps)
            },
            ...(systemDefaultRow ? { alternate: systemDefaultRow } : {})
          }
  return {
    destination: mappedPath,
    kind: worktreeRoot ? 'workspace' : 'file',
    ...rows,
    ...(secondaryActions.length > 0 ? { secondaryActions } : {})
  }
}
