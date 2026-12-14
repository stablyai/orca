import type { HttpLinkDestination } from '@/lib/browser/navigation/http-link-destinations'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  captureWorktreeCreationGeneration,
  isWorktreeCreationGenerationCurrent,
  rebaseWorktreeCreationGenerationAfterActivation
} from '@/lib/workspace/creation/worktree-creation-ownership-generation'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import {
  isPathOutsideAllowedDirectoriesError,
  isUncHostAccessCancelledError
} from '../../../../../../shared/file-access/local-file-access'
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
  /** Require the resolved file to stay inside worktreePath (no cross-workspace fallback, host grant, symlink escape, or directory). */
  confineToWorktree?: boolean
  onContainmentRefused?: (reason: 'outside-worktree' | 'is-directory') => void
  /** Explicit terminal opt-in: guard editor open across pending and canceled worktree creation. */
  guardWorktreeCreation?: boolean
  /** Pre-captured generation from a terminal click before async path probing. */
  terminalCreationGeneration?: number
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
  fileContext: Parameters<typeof statUserOpenedPath>[0],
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
  // Why: loss of contact with the host is not evidence the file is gone.
  deps.onOpenFailure({ verdict: missing ? 'missing' : 'unverifiable', error })
}

/** Stat a confined path directly, refusing symlink escapes, out-of-root errors, and directories. */
export async function statConfinedFile(
  fileContext: Parameters<typeof statUserOpenedPath>[0],
  mappedFilePath: string,
  isCurrentRequest: () => boolean,
  deps: Pick<TerminalFileOpenDeps, 'onContainmentRefused' | 'onOpenFailure'>
): Promise<{ isDirectory: false; escapesWorktree: false } | null> {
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

/** Undefined for unguarded/non-editor routes; null rejects captures made while creation is visible. */
export function captureTerminalEditorCreationGeneration(
  deps: TerminalFileOpenDeps
): number | null | undefined {
  if (
    deps.openWithSystemDefault === true ||
    deps.downloadOnly === true ||
    deps.explicitDestination === 'orca-browser' ||
    deps.browserDestination !== undefined ||
    deps.openInSourceGroupSurface === 'browser' ||
    (deps.guardWorktreeCreation !== true && deps.terminalCreationGeneration === undefined)
  ) {
    return undefined
  }
  return (
    deps.terminalCreationGeneration ??
    captureWorktreeCreationGeneration(isFloatingWorkspaceId(deps.worktreeId))
  )
}

const UNGUARDED_EDITOR_OPEN: { canSelect?: () => boolean } = {}

/** Guards staleness before refusal toast/activation and rebases self-activated creating targets. */
export function prepareTerminalEditorOpen(
  target: { worktreeId: string; executionHostId: ExecutionHostId },
  generation: number | undefined,
  isCurrentRequest: () => boolean,
  scopeKept: boolean,
  refuseScope: () => boolean
): { canSelect?: () => boolean } | null {
  // The floating panel lives above main-pane creation and owns only its own isolated workspace.
  const effectiveGeneration = isFloatingWorkspaceId(target.worktreeId) ? undefined : generation
  if (
    !isCurrentRequest() ||
    (effectiveGeneration !== undefined && !isWorktreeCreationGenerationCurrent(effectiveGeneration))
  ) {
    return null
  }
  if (!scopeKept) {
    refuseScope()
    return null
  }
  let settlementGen = effectiveGeneration
  if (target.worktreeId) {
    activateAndRevealWorkspace(target.worktreeId, {
      providesInitialSurface: true,
      executionHostId: target.executionHostId
    })
    if (effectiveGeneration !== undefined) {
      const rebased = rebaseWorktreeCreationGenerationAfterActivation(
        effectiveGeneration,
        target.worktreeId,
        isCurrentRequest
      )
      if (rebased === null) {
        return null
      }
      settlementGen = rebased
    }
  }
  return settlementGen !== undefined
    ? { canSelect: () => isWorktreeCreationGenerationCurrent(settlementGen) }
    : UNGUARDED_EDITOR_OPEN
}
