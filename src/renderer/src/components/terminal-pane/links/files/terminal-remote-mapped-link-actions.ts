import {
  getConnectionExecutionHostId,
  isRemoteExecutionHostId
} from '#shared/execution-host/execution-host'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import type { Translate } from '@/i18n/use-translate'
import { findPathFromTerminalCwd } from '@/lib/files/open/terminal-host-workspace-file'
import { getRevealInFileManagerLabel } from '@/lib/files/os-open/reveal-in-file-manager'
import {
  findRemotePathMappingForHost,
  notifyRemoteMappedLocalOpenFailure,
  openRemoteMappedLocalFile
} from '@/lib/files/os-open/remote-mapped-local-open'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useAppStore } from '@/store/index'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { TerminalFileLinkActionDeps } from './terminal-file-link-actions'
import { isLiveCwdLink } from './terminal-file-open-deps'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { terminalFileSourceHost } from './terminal-worktree-path-link'

type LinkActionRows = {
  primary: LinkAction
  alternate?: LinkAction
}

const LIVE_CWD_ACTION_LOOKUP_MS = 2_000

async function resolvePopoverRemotePath(
  fileContext: TerminalFileContext,
  deps: TerminalFileLinkActionDeps,
  fallbackPath: string
): Promise<string | null> {
  if (!isLiveCwdLink(deps)) {
    return fallbackPath
  }
  try {
    const livePath = await findPathFromTerminalCwd(fileContext, deps.relativeLinkPath, {
      terminalHandle: deps.terminalHandle,
      cwd: deps.relativeLinkCwd,
      timeoutMs: LIVE_CWD_ACTION_LOOKUP_MS
    })
    return livePath ?? fallbackPath
  } catch {
    // Do not open or reveal a potentially stale startup-directory copy when live cwd lookup fails.
    return null
  }
}

/**
 * Adds explicit "Open on this computer" and reveal actions when a remote file path matches a
 * user-configured client-local path mapping. Pure in-memory prefix match; disk checks run only on click.
 */
export function applyRemoteMappedFileLinkActions({
  filePath,
  mappedPath,
  line,
  column,
  deps,
  fileContext,
  opensInPlace,
  isWorktreeRoot,
  rows,
  secondaryActions,
  t
}: {
  filePath: string
  mappedPath: string
  line: number | null
  column: number | null
  deps: TerminalFileLinkActionDeps
  fileContext: TerminalFileContext
  opensInPlace: boolean
  isWorktreeRoot: boolean
  rows: LinkActionRows
  secondaryActions: LinkAction[]
  t: Translate
}): { rows: LinkActionRows; secondaryActions: LinkAction[] } {
  if (!fileContext.sourceHostResolved || opensInPlace || isWorktreeRoot || deps.confineTo) {
    return { rows, secondaryActions }
  }
  const state = useAppStore.getState()
  const remoteHostId =
    terminalFileSourceHost(state, fileContext) ??
    getConnectionExecutionHostId(fileContext.connectionId)
  if (!isRemoteExecutionHostId(remoteHostId)) {
    return { rows, secondaryActions }
  }
  const matched = findRemotePathMappingForHost(state.settings, remoteHostId, mappedPath)
  if (!matched) {
    return { rows, secondaryActions }
  }

  const runLocalAction = async (mode: 'open' | 'reveal'): Promise<void> => {
    const isCurrent = beginLinkOpenRequest()
    const targetRemotePath = await resolvePopoverRemotePath(fileContext, deps, mappedPath)
    if (!isCurrent()) {
      return
    }
    if (targetRemotePath === null) {
      notifyRemoteMappedLocalOpenFailure(mappedPath, mode)
      return
    }
    await openRemoteMappedLocalFile({
      hostId: remoteHostId,
      remotePath: targetRemotePath,
      mode,
      ...(mode === 'open' ? { line, column, htmlHash: deps.htmlHash } : {})
    })
  }

  const openLocalRow: LinkAction = {
    external: true,
    label: t(
      'auto.components.terminal.pane.TerminalLinkActionPopover.openOnThisComputer',
      'Open on this computer'
    ),
    run: () => runLocalAction('open')
  }
  const revealLocalRow: LinkAction = {
    external: true,
    label: getRevealInFileManagerLabel(t),
    run: () => runLocalAction('reveal')
  }

  if (matched.mapping.openLocallyByDefault) {
    // Preserve an explicit remote-host open option alongside the fallback-capable default primary action.
    const openLocalDefaultRow: LinkAction = {
      external: true,
      label: openLocalRow.label,
      run: () => openDetectedFilePath(filePath, line, column, deps)
    }
    const openOnHostRow: LinkAction = {
      ...rows.primary,
      run: () =>
        openDetectedFilePath(filePath, line, column, { ...deps, skipRemotePathMapping: true })
    }
    return {
      rows: { ...rows, primary: openLocalDefaultRow },
      secondaryActions: [openOnHostRow, revealLocalRow, ...secondaryActions]
    }
  }

  return {
    rows,
    secondaryActions: [openLocalRow, revealLocalRow, ...secondaryActions]
  }
}
