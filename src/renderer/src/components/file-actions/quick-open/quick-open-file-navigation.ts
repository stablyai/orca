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
import { resolveWslRepoWorktreeBasePath } from '../../../../../shared/file-access/wsl-paths'
import {
  isQuickOpenAbsolutePath,
  quickOpenPathText,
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
  {
    onOpened,
    targetGroupId
  }: {
    /** Runs in the open's own tick, so a dialog drops its focus trap before the editor takes focus. */
    onOpened?: () => void
    targetGroupId?: string
  } = {}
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
  const isAbsolute = isQuickOpenAbsolutePath(selectedPath)
  let filePath = isAbsolute ? resolvePastedPath(selectedPath) : joinPath(root, selectedPath)
  let relativePath = getRelativePathInsideRoot(filePath, root) ?? filePath
  const context = { ...route, worktreeId, worktreePath: root }
  const typedPath = rawQuery && quickOpenPathText(rawQuery)
  const literalQuery = typedPath?.replace(/\\/g, '/')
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
  if (isAbsolute && typedPath && typedPath !== selectedPath && target.kind !== 'environment') {
    try {
      const literalPath = resolvePastedPath(typedPath)
      const literalStats = await statUserOpenedPath(context, literalPath)
      assertCurrent()
      if (literalStats.isDirectory) {
        throw new Error(chooseFileNotDirectoryMessage())
      }
      filePath = literalPath
      relativePath = literalStats.escapesWorktree
        ? filePath
        : (getRelativePathInsideRoot(filePath, root) ?? filePath)
      literalSelected = true
    } catch (error) {
      if (!isMissingRuntimePathError(error)) {
        throw error
      }
    }
  }
  let terminalArtifactGrantId: string | undefined
  let grantReadOnly = false
  if (target.kind === 'environment' && isAbsolute) {
    let literal: RuntimeTerminalPathResolution | undefined
    if (typedPath && typedPath !== selectedPath) {
      literal = await callRuntimeRpc(target, 'files.resolveTerminalPath', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        pathText: typedPath,
        forSave: false
      })
      assertCurrent()
      literalSelected = literal.exists
    }
    const resolved =
      literalSelected && literal
        ? literal
        : await callRuntimeRpc(target, 'files.resolveTerminalPath', {
            worktree: toRuntimeWorktreeSelector(worktreeId),
            pathText: filePath,
            forSave: false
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
    const stats = await statUserOpenedPath(context, filePath)
    assertCurrent()
    if (stats.escapesWorktree) {
      relativePath = filePath
    }
    if (stats.isDirectory) {
      throw new Error(chooseFileNotDirectoryMessage())
    }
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
      targetGroupId,
      focusEditor: true,
      requireSelectionForResult: !literalSelected && navigation.line !== undefined
    }
  )
  onOpened?.()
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

function chooseFileNotDirectoryMessage(): string {
  return translate(
    'auto.components.QuickOpen.chooseFileNotDirectory',
    'Choose a file rather than a directory.'
  )
}
