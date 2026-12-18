import {
  prepareQuickOpenFiles,
  rankQuickOpenFiles
} from '../../../../../shared/quick-open/quick-open-path-search'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/components/editor/view-mode/markdown-preview-controls'
import { joinPath, getRelativePathInsideRoot } from '@/lib/path'
import { useAppStore } from '@/store'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { RuntimeTerminalPathResolution } from '../../../../../shared/terminal/runtime-terminal-file-path'
import { resolveWslRepoWorktreeBasePath } from '../../../../../shared/file-access/wsl-paths'
import {
  isQuickOpenAbsolutePath,
  type QuickOpenQueryTarget
} from '../../../../../shared/quick-open/quick-open-query-target'
import { hostAbsentRefusal } from '../../terminal-pane/host-files/host-file-refusal'
import { hostSavesGrantedFiles } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '../../right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { translate } from '@/i18n/i18n'

export async function openQuickOpenFile(
  selectedPath: string,
  worktreeId: string,
  root: string,
  navigation: QuickOpenQueryTarget,
  rawQuery?: string,
  assertInteractionCurrent: () => void = () => {},
  targetGroupId?: string
): Promise<string | undefined> {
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
  if (isAbsolute && rawQuery && rawQuery.trim() !== selectedPath && target.kind !== 'environment') {
    try {
      const literalPath = resolvePastedPath(rawQuery.trim())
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
    if (rawQuery && rawQuery.trim() !== selectedPath) {
      literal = await callRuntimeRpc<RuntimeTerminalPathResolution>(
        target,
        'files.resolveTerminalPath',
        {
          worktree: toRuntimeWorktreeSelector(worktreeId),
          pathText: rawQuery.trim()
        }
      )
      assertCurrent()
      literalSelected = literal.exists
    }
    const resolved =
      literalSelected && literal
        ? literal
        : await callRuntimeRpc<RuntimeTerminalPathResolution>(target, 'files.resolveTerminalPath', {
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
      // An untargeted caller ignores the open's promise, so a throw there would go unhandled.
      assertCurrent: targetGroupId ? assertCurrent : undefined,
      requireSelectionForResult:
        !!targetGroupId || (!literalSelected && navigation.line !== undefined)
    }
  )
  if (!literalSelected && navigation.line !== undefined) {
    const fileId = typeof opened === 'string' ? opened : await opened
    assertCurrent()
    if (!fileId) {
      return
    }
    if (lineRevealNeedsSourceView(filePath, detectLanguage(filePath))) {
      useAppStore.getState().setMarkdownViewMode(fileId, 'source')
    }
    const { line, column } = navigation
    const reveal = (viewStateId?: string): void =>
      scheduleEditorLineReveal(useAppStore.getState, filePath, line, column, fileId, {
        viewStateId
      })
    if (!targetGroupId) {
      reveal()
      return fileId
    }
    // Why: until main draws the tab, another pane showing this file would take the reveal.
    afterPendingEntityTabs(worktreeId, fileId, () => {
      const tab = store.findTabForEntityInGroup(worktreeId, targetGroupId, fileId, 'editor')
      if (tab) {
        reveal(tab.id)
      }
    })
    return fileId
  }
  return targetGroupId ? opened : undefined
}

function chooseFileNotDirectoryMessage(): string {
  return translate(
    'auto.components.QuickOpen.chooseFileNotDirectory',
    'Choose a file rather than a directory.'
  )
}
