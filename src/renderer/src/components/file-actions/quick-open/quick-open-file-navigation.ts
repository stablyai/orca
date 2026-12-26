import {
  prepareQuickOpenFiles,
  rankQuickOpenFiles
} from '../../../../../shared/quick-open/quick-open-path-search'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import { joinPath, getRelativePathInsideRoot } from '@/lib/path'
import { useAppStore } from '@/store'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { RuntimeTerminalPathResolution } from '../../../../../shared/terminal/runtime-terminal-file-path'
import {
  parseWslUncPath,
  resolveWslRepoWorktreeBasePath
} from '../../../../../shared/file-access/wsl-paths'
import {
  isQuickOpenDirectPath,
  isQuickOpenHomePath,
  type QuickOpenQueryTarget
} from '../../../../../shared/quick-open/quick-open-query-target'
import { hostAbsentRefusal } from '@/lib/files/open/host-file-refusal'
import { hostSavesGrantedFiles } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { translate } from '@/i18n/i18n'

export async function openQuickOpenFile(
  selectedPath: string,
  worktreeId: string,
  root: string,
  navigation: QuickOpenQueryTarget,
  rawQuery?: string,
  assertInteractionCurrent: () => void = () => {},
  /** Runs in the open's own tick, so a dialog drops its focus trap before the editor takes focus. */
  onOpened: () => void = () => {}
): Promise<void> {
  const guard = captureFileExplorerOperationGuard(
    worktreeId,
    getFileExplorerOperationOwner(worktreeId)
  )
  const assertCurrent = (): void => {
    guard.assertCurrent()
    assertInteractionCurrent()
  }
  assertCurrent()
  const route = guard.route
  const target = route.target
  const resolvePastedPath = (path: string): string =>
    target.kind !== 'environment' &&
    !route.connectionId &&
    window.api.platform?.get().platform === 'win32'
      ? resolveWslRepoWorktreeBasePath(root, path)
      : path
  const isHome = isQuickOpenHomePath(selectedPath)
  const isDirect = isQuickOpenDirectPath(selectedPath)
  assertHomePathSupported(isHome, target, route.connectionId, root)
  let filePath = isDirect ? resolvePastedPath(selectedPath) : joinPath(root, selectedPath)
  let relativePath = getRelativePathInsideRoot(filePath, root) ?? filePath
  const context = { ...route, worktreeId, worktreePath: root }
  const literalQuery = rawQuery?.trim().replace(/\\/g, '/')
  const normalizedSelection = selectedPath.replace(/\\/g, '/')
  let literalSelected = Boolean(
    literalQuery &&
    (normalizedSelection === literalQuery ||
      normalizedSelection.endsWith(`/${literalQuery}`) ||
      (navigation.line !== undefined &&
        normalizedSelection.endsWith(literalQuery.slice(navigation.pathQuery.length)) &&
        rankQuickOpenFiles(literalQuery, prepareQuickOpenFiles([normalizedSelection]), 1).length >
          0))
  )
  if (isDirect && rawQuery && rawQuery.trim() !== selectedPath && target.kind !== 'environment') {
    const resolvedLiteral = await tryResolveLiteralLocalPath(
      context,
      resolvePastedPath(rawQuery.trim()),
      root,
      assertCurrent
    )
    if (resolvedLiteral) {
      filePath = resolvedLiteral.filePath
      relativePath = resolvedLiteral.relativePath
      literalSelected = true
    }
  }
  let terminalArtifactGrantId: string | undefined
  let grantReadOnly = false
  if (target.kind === 'environment' && isDirect) {
    let literal: RuntimeTerminalPathResolution | undefined
    if (rawQuery && rawQuery.trim() !== selectedPath) {
      literal = await callRuntimeRpc(target, 'files.resolveTerminalPath', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        pathText: rawQuery.trim()
      })
      assertCurrent()
      literalSelected = literal.exists
    }
    const resolved =
      literalSelected && literal
        ? literal
        : await callRuntimeRpc(target, 'files.resolveTerminalPath', {
            worktree: toRuntimeWorktreeSelector(worktreeId),
            pathText: filePath
          })
    assertCurrent()
    if (resolved.openTarget?.kind === 'absolute-file') {
      // Why: a host file outside its workspaces is readable only through the grant it issued.
      terminalArtifactGrantId = resolved.openTarget.grantId
      grantReadOnly =
        resolved.openTarget.readOnly === true ||
        !(await hostSavesGrantedFiles(target.environmentId))
      filePath = resolved.openTarget.absolutePath
      relativePath = filePath
    } else if (
      !resolved.exists &&
      getRelativePathInsideRoot(resolved.absolutePath ?? filePath, root) === null
    ) {
      throw await hostAbsentRefusal(target.environmentId, resolved.absolutePath ?? filePath)
    } else if (
      !resolved.exists ||
      resolved.isDirectory ||
      !resolved.absolutePath ||
      resolved.relativePath === null
    ) {
      throw new Error(
        translate(
          'auto.components.QuickOpen.hostCouldNotOpenPath',
          'The host could not open this file path.'
        )
      )
    } else {
      filePath = resolved.absolutePath
      relativePath = resolved.relativePath
    }
  } else {
    const resolvedLocal = await statLocalQuickOpenFile(context, filePath, root, assertCurrent)
    filePath = resolvedLocal.filePath
    relativePath = resolvedLocal.relativePath
  }
  assertCurrent()
  const store = useAppStore.getState()
  const opened = store.openFile(
    {
      filePath,
      relativePath,
      worktreeId,
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null,
      ...(route.connectionId && getRelativePathInsideRoot(filePath, root) === null
        ? { externalSshTargetId: route.connectionId }
        : {}),
      ...(terminalArtifactGrantId
        ? { terminalArtifactGrantId, ...(grantReadOnly ? { readOnly: true } : {}) }
        : {}),
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    {
      focusEditor: true,
      requireSelectionForResult: !literalSelected && navigation.line !== undefined
    }
  )
  onOpened()
  if (!literalSelected && navigation.line !== undefined) {
    const fileId = typeof opened === 'string' ? opened : await opened
    guard.assertCurrent()
    if (!fileId) {
      return
    }
    if (lineRevealNeedsSourceView(filePath, detectLanguage(filePath))) {
      useAppStore.getState().setMarkdownViewMode(fileId, 'source')
    }
    scheduleEditorLineReveal(
      useAppStore.getState,
      filePath,
      navigation.line,
      navigation.column,
      fileId
    )
  }
}

function assertHomePathSupported(
  isHome: boolean,
  target: { kind: string },
  connectionId: string | undefined,
  root: string
): void {
  if (isHome && target.kind !== 'environment' && (connectionId || parseWslUncPath(root))) {
    throw new Error(
      translate(
        'auto.components.QuickOpen.homeRelativeHostUnsupported',
        'Home-relative paths cannot be expanded for this workspace host. Enter the full path instead.'
      )
    )
  }
}

async function tryResolveLiteralLocalPath(
  context: Parameters<typeof statUserOpenedPath>[0],
  literalPath: string,
  root: string,
  assertCurrent: () => void
): Promise<{ filePath: string; relativePath: string } | null> {
  try {
    return await statLocalQuickOpenFile(context, literalPath, root, assertCurrent)
  } catch (error) {
    if (!isMissingRuntimePathError(error)) {
      throw error
    }
    return null
  }
}

async function statLocalQuickOpenFile(
  context: Parameters<typeof statUserOpenedPath>[0],
  initialPath: string,
  root: string,
  assertCurrent: () => void
): Promise<{ filePath: string; relativePath: string }> {
  const stats = await statUserOpenedPath(context, initialPath)
  assertCurrent()
  if (stats.isDirectory) {
    throw new Error(chooseFileNotDirectoryMessage())
  }
  const filePath = stats.resolvedPath ?? initialPath
  const relativePath = stats.escapesWorktree
    ? filePath
    : (getRelativePathInsideRoot(filePath, root) ?? filePath)
  return { filePath, relativePath }
}

function chooseFileNotDirectoryMessage(): string {
  return translate(
    'auto.components.QuickOpen.chooseFileNotDirectory',
    'Choose a file rather than a directory.'
  )
}
