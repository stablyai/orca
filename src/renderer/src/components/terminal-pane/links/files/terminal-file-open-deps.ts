import type { HttpLinkDestination } from '@/lib/browser/navigation/http-link-destinations'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import { showOutsideDirectoryFolderToast } from '@/lib/files/open/file-link-open-failure-toast'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  isPathOutsideAllowedDirectoriesError,
  isUncHostAccessCancelledError
} from '../../../../../../shared/file-access/local-file-access'
import { isSshWorkspaceGrantRefusal } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { HostFileRefusal } from '../../host-files/host-file-refusal'
import {
  getTerminalFileContext,
  getTerminalFileSystemOpenOwnerHostId,
  type TerminalFileContext
} from '../../host-files/terminal-file-path-mapping'
import {
  CLIENT_LOCAL_FILE_TARGET,
  hostGrantedEditorFields,
  resolveHostWorkspaceFile,
  type HostWorkspaceFile
} from '../../host-files/terminal-host-workspace-file'
import type { ExplicitFileOpenDestination, FileOpenFailure } from './terminal-file-open-failure'

/** How openDetectedFilePath opens one detected path: its owner, gesture and destination. */
export type TerminalFileOpenDeps = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  wslDistro?: string | null
  /** Shift+modifier: the OS default app, or the other link-routing browser for a local HTML file. */
  openWithSystemDefault?: boolean
  /** Routes like openWithSystemDefault, but only saves a copy of the file or folder; never opens it. */
  downloadOnly?: boolean
  /** Where a local HTML file opens, chosen from its popover; otherwise link routing decides. */
  browserDestination?: HttpLinkDestination
  /** The paired-server terminal that printed the link; lets its host grant a file outside workspaces. */
  terminalHandle?: string | null
  /** Original relative link text so paired servers resolve against live terminal cwd first. */
  relativeLinkPath?: string | null
  /** Pane cwd fallback sent to the host when live terminal cwd is unavailable. */
  relativeLinkCwd?: string | null
  hostFileOnly?: boolean
  /** Reports a path that could not be verified before opening; skipped once a later open supersedes it. */
  onOpenFailure?: (failure: FileOpenFailure) => void
  /** The tab that owns the link; editor opens place themselves relative to its group. */
  sourceTabId?: string | null
  /** "Open in new tab": pins the source tab's group at activation, or refuses. */
  openInSourceGroup?: boolean
  /** Opt-in menu request; the legacy flag remains editor-only. */
  openInSourceGroupSurface?: 'internal' | 'browser'
  /** An explicit open button's destination: skips link routing and never falls back silently. */
  explicitDestination?: ExplicitFileOpenDestination
  /** An explicit 'orca-browser' open that showed no page (refused, unsupported, failed or unroutable). */
  onBrowserOpenFailure?: () => void
  /** Require the file to stay inside this folder (no cross-workspace fallback, host grant, symlink escape, or directory); it still opens in worktreeId. */
  confineTo?: ConfinedFolder
  onContainmentRefused?: (reason: 'outside-worktree' | 'is-directory') => void
  /** Opens the file in the window that shows deps.worktreeId instead; true when it went there. */
  openInOwnerWindow?: (open: OwnerWindowFileOpen) => boolean
}

export type ConfinedFolder = { worktreeId: string; worktreePath: string }

type OwnerWindowFileOpen = {
  filePath: string
  line: number | null
  column: number | null
  destination?: ExplicitFileOpenDestination
}

/** Hands an Orca-surface open to deps.openInOwnerWindow, keeping where it would have opened here. */
export function routeFileOpenToOwnerWindow(
  deps: TerminalFileOpenDeps,
  open: Omit<OwnerWindowFileOpen, 'destination'> & {
    worktreeId: string
    pageDestination: HttpLinkDestination | null
    isCurrentRequest: () => boolean
  }
): boolean {
  // Why the worktree check: a file the host placed in another workspace is not the bot's to route.
  if (!deps.openInOwnerWindow || open.worktreeId !== deps.worktreeId || !open.isCurrentRequest()) {
    return false
  }
  const destination =
    deps.explicitDestination ?? (open.pageDestination === 'orca' ? 'orca-browser' : undefined)
  return deps.openInOwnerWindow({
    filePath: open.filePath,
    line: open.line,
    column: open.column,
    ...(destination ? { destination } : {})
  })
}

/** A terminal whose workspace host no single owner names: refused, never read as this computer's. */
export function refuseUnresolvedTerminalHost(
  fileContext: { sourceHostResolved: boolean },
  deps: Pick<TerminalFileOpenDeps, 'onOpenFailure'>,
  refuseExplicitNonEditorRoute: () => boolean
): boolean {
  if (fileContext.sourceHostResolved) {
    return false
  }
  if (!refuseExplicitNonEditorRoute()) {
    // Why: with no owner the host is unknown — refuse rather than touch this machine's files.
    deps.onOpenFailure?.({
      verdict: 'unverifiable',
      error: new Error('The terminal workspace host could not be determined')
    })
  }
  return true
}

export function reportTerminalFileOpenError(
  error: unknown,
  isCurrentRequest: () => boolean,
  deps: Pick<TerminalFileOpenDeps, 'onOpenFailure'>,
  fileContext: TerminalFileContext,
  filePath: string
): void {
  if (!isCurrentRequest() || !deps.onOpenFailure) {
    return
  }
  const missing = isMissingRuntimePathError(error)
  // A distro that stopped during the ask is said so, with Start, not "couldn't check".
  if (!missing && refuseStoppedWslHostFile(fileContext, filePath, true)) {
    return
  }
  if (error instanceof HostFileRefusal && error.details?.reason === 'outside-directory') {
    const targetPath = error.details.absolutePath
    const revealOwner = getTerminalFileSystemOpenOwnerHostId(fileContext)
    if (
      revealOwner &&
      showOutsideDirectoryFolderToast(targetPath, revealOwner, () =>
        refuseStoppedWslHostFile(fileContext, targetPath, true)
      )
    ) {
      return
    }
    deps.onOpenFailure({ verdict: 'unavailable', error })
    return
  }
  // Why: loss of contact with the host is not evidence the file is gone.
  deps.onOpenFailure({ verdict: missing ? 'missing' : 'unverifiable', error })
}

/** Stat a confined path directly, refusing symlink escapes, out-of-root errors, and directories. */
export async function statConfinedFile(
  confineTo: ConfinedFolder,
  mappedFilePath: string,
  isCurrentRequest: () => boolean,
  deps: Pick<
    TerminalFileOpenDeps,
    'runtimeEnvironmentId' | 'onContainmentRefused' | 'onOpenFailure'
  >
): Promise<{ isDirectory: false; escapesWorktree: false } | null> {
  const fileContext = getTerminalFileContext(
    confineTo.worktreeId,
    confineTo.worktreePath,
    deps.runtimeEnvironmentId
  )
  let statResult: Awaited<ReturnType<typeof statUserOpenedPath>>
  try {
    statResult = await statUserOpenedPath(fileContext, mappedFilePath)
  } catch (error) {
    if (isUncHostAccessCancelledError(error) || !isCurrentRequest()) {
      return null
    }
    if (isPathOutsideAllowedDirectoriesError(error)) {
      deps.onContainmentRefused?.('outside-worktree')
      return null
    }
    reportTerminalFileOpenError(error, isCurrentRequest, deps, fileContext, mappedFilePath)
    return null
  }
  if (!isCurrentRequest()) {
    return null
  }
  if (statResult.escapesWorktree) {
    deps.onContainmentRefused?.('outside-worktree')
    return null
  }
  if (statResult.isDirectory) {
    deps.onContainmentRefused?.('is-directory')
    return null
  }
  return { isDirectory: false, escapesWorktree: false }
}

export type ResolvedTerminalOpenState = {
  worktreeId: string
  worktreePath: string
  mappedFilePath: string
  fileContext: TerminalFileContext
  hostWorkspaceFile: HostWorkspaceFile | null
  hostGrant: ReturnType<typeof hostGrantedEditorFields> | null
  clientLocal: boolean
  statResult: { isDirectory: boolean; escapesWorktree: boolean }
}

/** Explorer can wake a stopped distro, so verify the final path on its host first. */
export async function resolveTerminalRevealTarget(
  fileContext: TerminalFileContext,
  mappedFilePath: string,
  deps: TerminalFileOpenDeps,
  isCurrentRequest: () => boolean
): Promise<Pick<ResolvedTerminalOpenState, 'fileContext' | 'mappedFilePath'> | null> {
  if (deps.confineTo) {
    // A host stat can follow symlinks without proving the target stayed in this folder.
    if (getTerminalFileSystemOpenOwnerHostId(fileContext) !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const stat = await statConfinedFile(deps.confineTo, mappedFilePath, isCurrentRequest, deps)
    return stat ? { fileContext, mappedFilePath } : null
  }
  try {
    return await resolveOrStatTerminalFile(
      fileContext,
      deps.worktreeId,
      deps.worktreePath,
      mappedFilePath,
      { ...deps, hostFileOnly: true, existenceOnly: true, allowOutsideDirectory: true },
      true,
      isCurrentRequest
    )
  } catch (error) {
    reportTerminalFileOpenError(error, isCurrentRequest, deps, fileContext, mappedFilePath)
    return null
  }
}

/** Resolve or stat a terminal file path; paired relative links check the terminal's live cwd first. */
export async function resolveOrStatTerminalFile(
  fileContext: TerminalFileContext,
  worktreeId: string,
  worktreePath: string,
  mappedFilePath: string,
  deps: TerminalFileOpenDeps & { existenceOnly?: true; allowOutsideDirectory?: true },
  openWithSystemDefault: boolean,
  isCurrentRequest: () => boolean
): Promise<ResolvedTerminalOpenState | null> {
  const fromOwner = (
    owner: NonNullable<Awaited<ReturnType<typeof resolveHostWorkspaceFile>>>
  ): ResolvedTerminalOpenState => {
    if (owner.kind === 'grant' || (owner.kind === 'exists' && deps.existenceOnly)) {
      return {
        worktreeId,
        worktreePath,
        mappedFilePath: owner.absolutePath,
        fileContext,
        hostWorkspaceFile: null,
        hostGrant: owner.kind === 'grant' ? hostGrantedEditorFields(owner) : null,
        clientLocal: false,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: true }
      }
    }
    if (owner.kind === 'client') {
      return {
        worktreeId,
        worktreePath,
        mappedFilePath,
        fileContext: { ...fileContext, target: CLIENT_LOCAL_FILE_TARGET, connectionId: undefined },
        hostWorkspaceFile: null,
        hostGrant: null,
        clientLocal: true,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: false }
      }
    }
    if (owner.kind === 'host') {
      return {
        worktreeId: owner.worktreeId,
        worktreePath: owner.worktreePath,
        mappedFilePath: owner.absolutePath,
        fileContext: {
          ...fileContext,
          worktreeId: owner.worktreeId,
          worktreePath: owner.worktreePath
        },
        hostWorkspaceFile: owner,
        hostGrant: null,
        clientLocal: false,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: false }
      }
    }
    throw new Error(`Unable to open terminal file target: ${mappedFilePath}`)
  }

  if (deps.relativeLinkPath && deps.runtimeEnvironmentId && deps.terminalHandle) {
    try {
      const liveOwner = await resolveHostWorkspaceFile(fileContext, deps.relativeLinkPath, {
        ...deps,
        openWithSystemDefault,
        hostFileOnly: true,
        forceHostResolve: true,
        cwd: deps.relativeLinkCwd
      })
      if (liveOwner) {
        return fromOwner(liveOwner)
      }
    } catch (liveError) {
      if (!isCurrentRequest()) {
        return null
      }
      if (!isMissingRuntimePathError(liveError) && !isSshWorkspaceGrantRefusal(liveError)) {
        throw liveError
      }
    }
    if (!isCurrentRequest()) {
      return null
    }
  }
  const owner = await resolveHostWorkspaceFile(fileContext, mappedFilePath, {
    ...deps,
    openWithSystemDefault
  })
  if (owner) {
    return fromOwner(owner)
  }
  const statResult = await statUserOpenedPath(fileContext, mappedFilePath)
  return {
    worktreeId,
    worktreePath,
    mappedFilePath,
    fileContext,
    hostWorkspaceFile: null,
    hostGrant: null,
    clientLocal: false,
    statResult
  }
}
