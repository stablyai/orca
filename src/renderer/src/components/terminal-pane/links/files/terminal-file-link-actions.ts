import { buildHttpLinkActions } from '@/lib/browser/navigation/http-link-destinations'
import { openDetectedFilePath } from './terminal-file-open-routing'
import {
  getTerminalFileContext,
  mapTerminalFilePath,
  shouldOpenTerminalFileWithSystemDefault,
  terminalLinkWslDistro
} from '../../host-files/terminal-file-path-mapping'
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
  getLocalPathOpenOwnerForRoute,
  isLocalPathOpenBlocked
} from '@/lib/files/os-open/local-path-open-guard'
import '@/store/slices/editor/tabs/editor-open-target-group'
import { canOpenLinkInSourceGroup } from '@/lib/links/placement/link-open-intent'
import { normalizeFileLinkOpenPlacement } from '../../../../../../shared/file-links/file-link-open-placement'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { wslHostDefaultAppOwner } from '@/runtime/files/reads/runtime-file-wsl-host-open'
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
  /** Chat files belong to their host even when this computer has the same path. */
  hostFileOnly?: boolean
  onOpenFailure?: (failure: FileOpenFailure) => void
  /** The tab that owns the link; editor opens place themselves relative to its group. */
  sourceTabId?: string | null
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
  const storeState = useAppStore.getState()
  const worktreeRoot = resolveKnownWorktreeRootPathLink(mappedPath, storeState, fileContext)
  const canOpenWithSystemDefault = shouldOpenTerminalFileWithSystemDefault(fileContext)
  // A WSL host's file on this Windows desktop opens in place, with no copy to download first.
  const opensInPlace =
    canOpenWithSystemDefault ||
    (fileContext.sourceHostResolved && wslHostDefaultAppOwner(fileContext) !== null)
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
                  openWithSystemDefault: true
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
        run: () => revealInFileManager(mappedPath, revealOwner)
      }
    : null
  const placementSetting = normalizeFileLinkOpenPlacement(
    storeState.settings?.fileLinkOpenPlacement
  )
  // Why: eligibility is unknown until the path resolves, so the row may still be refused then.
  const canOfferAlternatePlacement =
    !worktreeRoot &&
    !looksLikeFolder &&
    fileContext.sourceHostResolved &&
    canOpenLinkInSourceGroup(storeState, deps.worktreeId, deps.sourceTabId)
  const alternatePlacementRow = !canOfferAlternatePlacement
    ? null
    : placementSetting === 'current-group'
      ? {
          label: t(
            'auto.components.terminal.pane.TerminalLinkActionPopover.openToSide',
            'Open to the side'
          ),
          run: () =>
            openDetectedFilePath(filePath, line, column, {
              ...deps,
              placement: 'split'
            })
        }
      : {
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
  const secondaryActions = [downloadRow, alternatePlacementRow, revealRow].filter(
    (row) => row !== null
  )
  const rows =
    !worktreeRoot && canOpenWithSystemDefault && isHtmlFilePath(mappedPath)
      ? buildHttpLinkActions(
          localHtmlFileDestinations(),
          (browserDestination) =>
            openDetectedFilePath(filePath, line, column, { ...deps, browserDestination }),
          undefined,
          t
        )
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
