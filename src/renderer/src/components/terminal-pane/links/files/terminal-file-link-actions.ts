import {
  buildHttpLinkActions,
  httpLinkDestinationLabel
} from '@/lib/browser/navigation/http-link-destinations'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  isLiveCwdLink,
  statConfinedFile,
  type LiveCwdLink,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { applyRemoteMappedFileLinkActions } from './terminal-remote-mapped-link-actions'
import {
  getTerminalFileContext,
  mapTerminalFilePath,
  matchPanePathForm,
  shouldOpenTerminalFileWithSystemDefault,
  terminalLinkWslDistro
} from '../../host-files/terminal-file-path-mapping'
import {
  isHtmlFilePath,
  localHtmlFileDestinations
} from '@/lib/files/open/local-html-file-destinations'
import { isTerminalLinkDirectActivation } from '../gestures/terminal-link-activation'
import { requestTerminalLinkAction } from '../terminal-link-action-request'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import { findPathFromTerminalCwd } from '@/lib/files/open/terminal-host-workspace-file'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'
import { translate } from '@/i18n/i18n'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import {
  getRevealInFileManagerLabel,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { useAppStore } from '@/store/index'
import {
  getLocalPathOpenOwnerForRoute,
  isLocalPathOpenBlocked
} from '@/lib/files/os-open/local-path-open-guard'
import { canOpenLinkInSourceGroup } from '@/lib/links/placement/link-open-intent'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { wslHostDefaultAppOwner } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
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
  htmlHash?: string
  confineTo?: TerminalFileOpenDeps['confineTo']
  onContainmentRefused?: (reason: 'outside-worktree' | 'is-directory') => void
  openInOwnerWindow?: TerminalFileOpenDeps['openInOwnerWindow']
  wakeHost?: TerminalFileOpenDeps['wakeHost']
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
    copyValue: actions.destination,
    ...(actions.kind === 'file' && isLiveCwdLink(deps)
      ? { lookUpCopyValue: () => lookUpLiveCwdPath(deps, actions.destination) }
      : {})
  })
}

// Why short: browsers drop the right to write the clipboard a few seconds after the click.
const LIVE_CWD_LOOKUP_MS = 2_000

/** Copy must name the file Open opens, so it asks for the terminal's live cwd as Open does. */
async function lookUpLiveCwdPath(deps: LiveCwdLink, paneCwdPath: string): Promise<string> {
  const context = getTerminalFileContext(
    deps.worktreeId,
    deps.worktreePath,
    deps.runtimeEnvironmentId
  )
  try {
    // Why a deadline here: the call's own timeout skips time spent queued or joining a slow host check.
    const liveCwdPath = await waitForPromiseWithSignal(
      findPathFromTerminalCwd(context, deps.relativeLinkPath, {
        terminalHandle: deps.terminalHandle,
        cwd: deps.relativeLinkCwd,
        timeoutMs: LIVE_CWD_LOOKUP_MS
      }),
      AbortSignal.timeout(LIVE_CWD_LOOKUP_MS)
    )
    return liveCwdPath ? matchPanePathForm(liveCwdPath, paneCwdPath) : paneCwdPath
  } catch {
    // Why: an unreachable, slow or older host can't name it; the pane's cwd is still the best guess.
    return paneCwdPath
  }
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
  const canOpenWithSystemDefault = shouldOpenTerminalFileWithSystemDefault(fileContext)
  // A WSL host's file on this Windows desktop opens in place, with no copy to download first.
  const opensInPlace =
    canOpenWithSystemDefault ||
    (fileContext.sourceHostResolved && wslHostDefaultAppOwner(fileContext) !== null)
  // Hover is synchronous: avoid a stat per link, so only a trailing separator marks a folder.
  const looksLikeFolder = options?.directoryHint === true || /[/\\]$/.test(mappedPath)
  const mayBeFolder = line === null && !/\.[^./\\]+$/.test(mappedPath)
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
      : // Why: "Open folder" may list it in Orca, so a local folder keeps its own OS row.
        looksLikeFolder && !canOpenWithSystemDefault
        ? null
        : opensInPlace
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
                  openWithSystemDefault: true,
                  skipRemotePathMapping: true
                })
            }
  // Why: a paired web client has no local disk to save into.
  const downloadRow =
    systemDefaultRow && !opensInPlace && !isPairedWebClientWindow()
      ? {
          label: t('auto.components.terminal.pane.TerminalLinkActionPopover.download', 'Download…'),
          run: () => openDetectedFilePath(filePath, line, column, { ...deps, downloadOnly: true })
        }
      : null
  // Omit remote reveal: rows have no disabled state and the file manager only shows local files.
  const revealOwner = getLocalPathOpenOwnerForRoute({
    runtimeEnvironmentId: deps.runtimeEnvironmentId
  })
  const canReveal =
    !worktreeRoot &&
    canOpenWithSystemDefault &&
    sourceOwner?.kind === 'local' &&
    !isLocalPathOpenBlocked(revealOwner)
  // Why the shared reveal: it selects a folder (or a macOS .app bundle) in its parent, never opens it.
  const revealRow = canReveal
    ? {
        external: true,
        label: getRevealInFileManagerLabel(t),
        run: async () => {
          if (deps.confineTo) {
            const confinedStat = await statConfinedFile(
              deps.confineTo,
              mappedPath,
              beginLinkOpenRequest(),
              deps
            )
            if (!confinedStat) {
              return
            }
          }
          await revealInFileManager(mappedPath, revealOwner)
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
    !canOpenWithSystemDefault &&
    !looksLikeFolder &&
    isHtmlFilePath(mappedPath) &&
    canShowWorkspaceFileBrowserAction(useAppStore.getState(), deps.worktreeId, mappedPath)
  const rows =
    !worktreeRoot && canOpenWithSystemDefault && isHtmlFilePath(mappedPath)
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
                  : mayBeFolder
                    ? t('auto.components.right.sidebar.FileExplorerRow.1a3df04ae1', 'Open')
                    : t(
                        'auto.components.terminal.pane.TerminalLinkActionPopover.openFile',
                        'Open file'
                      ),
              run: () => openDetectedFilePath(filePath, line, column, deps)
            },
            ...(systemDefaultRow ? { alternate: systemDefaultRow } : {})
          }
  const mappedActions = applyRemoteMappedFileLinkActions({
    filePath,
    mappedPath,
    line,
    column,
    deps,
    fileContext,
    opensInPlace,
    isWorktreeRoot: worktreeRoot !== null,
    rows,
    secondaryActions,
    t
  })
  return {
    destination: mappedPath,
    kind: worktreeRoot ? 'workspace' : 'file',
    ...mappedActions.rows,
    ...(mappedActions.secondaryActions.length > 0
      ? { secondaryActions: mappedActions.secondaryActions }
      : {})
  }
}
