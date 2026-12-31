import {
  getConnectionExecutionHostId,
  isRemoteExecutionHostId
} from '#shared/execution-host/execution-host'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import type { Translate } from '@/i18n/use-translate'
import { getRevealInFileManagerLabel } from '@/lib/files/os-open/reveal-in-file-manager'
import {
  findRemotePathMappingForHost,
  openRemoteMappedLocalFile
} from '@/lib/files/os-open/remote-mapped-local-open'
import { useAppStore } from '@/store/index'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { TerminalFileLinkActionDeps } from './terminal-file-link-actions'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { terminalFileSourceHost } from './terminal-worktree-path-link'

type LinkActionRows = {
  primary: LinkAction
  alternate?: LinkAction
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

  const openLocalRow: LinkAction = {
    external: true,
    label: t(
      'auto.components.terminal.pane.TerminalLinkActionPopover.openOnThisComputer',
      'Open on this computer'
    ),
    run: () =>
      void openRemoteMappedLocalFile({
        hostId: remoteHostId,
        remotePath: mappedPath,
        mode: 'open',
        line,
        column,
        htmlHash: deps.htmlHash
      })
  }
  const revealLocalRow: LinkAction = {
    external: true,
    label: getRevealInFileManagerLabel(t),
    run: () =>
      void openRemoteMappedLocalFile({
        hostId: remoteHostId,
        remotePath: mappedPath,
        mode: 'reveal'
      })
  }

  if (matched.mapping.openLocallyByDefault) {
    // Preserve an explicit remote-host open option alongside the promoted local-default primary action.
    const openOnHostRow: LinkAction = {
      ...rows.primary,
      run: () =>
        openDetectedFilePath(filePath, line, column, { ...deps, skipRemotePathMapping: true })
    }
    return {
      rows: { ...rows, primary: openLocalRow },
      secondaryActions: [openOnHostRow, revealLocalRow, ...secondaryActions]
    }
  }

  return {
    rows,
    secondaryActions: [openLocalRow, revealLocalRow, ...secondaryActions]
  }
}
