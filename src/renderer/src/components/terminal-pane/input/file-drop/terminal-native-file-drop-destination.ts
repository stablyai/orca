import { toast } from 'sonner'

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { isWorktreeUsingLocalWslRuntime } from './terminal-drop-local-wsl'
import { deliverNativeTerminalFileDrop } from './terminal-native-file-drop'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { captureTerminalMarkdownDrop } from './terminal-markdown-drop'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import type { EditorFileDropIneligibleFallback } from '@/components/editor/file-drop/editor-file-drop-routing'

export type NativeTerminalFileDropArgs = {
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  worktreeId: string
  tabId: string
  cwd: string | undefined
  pane: { id: number; leafId: string }
  paths: string[]
  readonly altKey?: boolean
  readonly originalSelectionCount?: number
  readonly originalClientPath?: string
  readonly isPaneCurrent?: () => boolean
}

/** Capture before preparation so asynchronous work cannot choose a replacement PTY. */
export function captureNativeTerminalFileDrop(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>
): (paths: string[], preparation?: { hadPreparationFailures?: boolean }) => Promise<void> {
  try {
    return captureNativeTerminalFileDropDestination(args)
  } catch (err) {
    toast.error(terminalFileDropErrorMessage(err, 'drop'))
    return async () => undefined
  }
}

export async function handleNativeTerminalFileDrop(
  args: NativeTerminalFileDropArgs
): Promise<void> {
  await captureNativeTerminalFileDrop(args)(args.paths)
}

function captureNativeTerminalFileDropDestination(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>
): (paths: string[], preparation?: { hadPreparationFailures?: boolean }) => Promise<void> {
  const {
    manager,
    paneTransports,
    worktreeId,
    tabId,
    cwd,
    pane,
    altKey,
    originalSelectionCount,
    originalClientPath,
    isPaneCurrent
  } = args
  const transport = paneTransports.get(pane.id)
  if (!transport) {
    return async () => undefined
  }
  const dropTarget = captureTerminalDropTarget(pane, transport)
  const state = useAppStore.getState()
  const owner = captureTerminalDropTransportOwner(transport)
  const worktreePath = resolveAgentStagingWorktreePath(
    worktreeId,
    owner?.runtimeEnvironmentId ? undefined : cwd,
    owner?.executionHostId,
    owner?.runtimeEnvironmentId
  )
  if (!worktreePath) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.ce8248b835',
        'Worktree path not available.'
      )
    )
    return async () => undefined
  }
  const localWslDrop = isWorktreeUsingLocalWslRuntime(state, worktreeId)
  const isCurrent = () =>
    (isPaneCurrent?.() ?? true) &&
    Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTarget))
  const prepareMarkdown =
    altKey &&
    isWindowsDesktopClient() &&
    originalSelectionCount === 1 &&
    originalClientPath &&
    /\.md$/i.test(originalClientPath)
      ? captureTerminalMarkdownDrop({ worktreeId, owner, isPaneCurrent: isCurrent })
      : undefined
  return async (paths, preparation) => {
    if (!paths.length || !isCurrent()) {
      return
    }
    try {
      owner?.assertCurrent()
      const deliverPaths = async (
        dataPaths: string[],
        fallback?: EditorFileDropIneligibleFallback,
        markdownIsCurrent?: () => boolean
      ): Promise<void> => {
        const fallbackIsCurrent = fallback?.isCurrent ?? (() => true)
        const deliveryIsCurrent = () =>
          isCurrent() && (markdownIsCurrent?.() ?? true) && fallbackIsCurrent()
        const importedResults =
          fallback?.kind === 'staged-runtime-paths' ? fallback.results : undefined
        if ((!dataPaths.length && !importedResults?.length) || !deliveryIsCurrent()) {
          return
        }
        try {
          owner?.assertCurrent()
          await deliverNativeTerminalFileDrop({
            manager,
            paneTransports,
            worktreeId,
            tabId,
            pane,
            dataPaths,
            alreadyImportedResults: importedResults,
            dropTarget,
            owner,
            worktreePath,
            localWslDrop,
            assertCurrent: () => {
              owner?.assertCurrent()
              if (!deliveryIsCurrent()) {
                throw new Error('Drop target changed before terminal delivery')
              }
            },
            isCurrent: deliveryIsCurrent
          })
        } catch (err) {
          toast.error(terminalFileDropErrorMessage(err, 'drop'))
        }
      }
      if (preparation?.hadPreparationFailures) {
        await deliverPaths(paths)
        return
      }
      const markdown = prepareMarkdown
        ? await prepareMarkdown([originalClientPath!], paths)
        : undefined
      const terminalPaths = markdown?.terminalPaths ?? paths
      if (terminalPaths.length) {
        await deliverPaths(terminalPaths, undefined, markdown?.isCurrent)
      } else if (markdown) {
        const previewResult = await markdown.openPreview()
        if (!markdown.isCurrent()) {
          return
        }
        if (previewResult === 'preview-accepted' || previewResult === 'preview-refused') {
          return
        }
        if (previewResult?.kind === 'source-paths') {
          await deliverPaths([...markdown.fallbackPaths], previewResult, markdown.isCurrent)
        } else if (previewResult?.kind === 'staged-runtime-paths') {
          await deliverPaths([], previewResult, markdown.isCurrent)
        }
      }
    } catch (err) {
      toast.error(terminalFileDropErrorMessage(err, 'drop'))
    }
  }
}
