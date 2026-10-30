// Main-owned layouts persist opens even without a window; remote-owned workspaces keep window routing.

import { randomUUID } from 'node:crypto'
import { detectLanguage } from '../../../shared/editor-language/editor-language-detect'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  RuntimeEditorFileOpen,
  RuntimeFileOpenPosition,
  RuntimeEditorTabReveal
} from '../../../shared/file-access/runtime-editor-file-open'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import type { RuntimeFileCommandHost } from './file-command-host'
import { isChatScratchWorktreeId } from './chat-scratch-file-root'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { windowOwns } from '../session-tabs/person/person-workspace-target'

export type EditorFileOpen = RuntimeEditorFileOpen

export type EditorOpenHost = {
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
  groupFor: (worktreeId: string) => string | undefined
  revealEditorTab?: (reveal: RuntimeEditorTabReveal) => void
  openInWindow: (open: EditorFileOpen) => void
  publishHeadlessTabs?: (worktreeId: string) => void
}

export function createRuntimeEditorFileOpener(
  host: Pick<EditorOpenHost, 'applyLayoutCommand' | 'groupFor' | 'publishHeadlessTabs'> & {
    getNotifier(): RuntimeNotifier | null | undefined
  }
): RuntimeFileCommandHost['openFile'] {
  return async (
    worktreeId,
    filePath,
    relativePath,
    runtimeEnvironmentId,
    navigation,
    position,
    preview
  ) => {
    if (isChatScratchWorktreeId(worktreeId)) {
      throw new Error('chat_scratch_not_openable')
    }
    // A teammate's own workspace opens headless, through main's layout, as on a paired server.
    const notifier = windowOwns(worktreeId) ? host.getNotifier() : null
    const open = {
      worktreeId,
      filePath,
      relativePath,
      runtimeEnvironmentId,
      navigation,
      position,
      ...(preview ? { preview } : {})
    }
    // Previews are browser tabs or view modes only the window can create; headless opens source.
    if (!notifier?.openFile || (ORCA_LAYOUT_OWNER_IS_MAIN && !preview)) {
      await openEditorFileThroughLayoutOwner(
        {
          ...host,
          revealEditorTab: (shown) => notifier?.revealEditorTab?.(shown),
          openInWindow: (inWindow) => openEditorFileInWindow(notifier, inWindow)
        },
        open
      )
      if (!notifier?.openFile) {
        host.publishHeadlessTabs?.(worktreeId)
      }
    } else {
      openEditorFileInWindow(notifier, open)
    }
  }
}

export async function openEditorFileThroughLayoutOwner(
  host: EditorOpenHost,
  open: EditorFileOpen
): Promise<void> {
  const basename = open.relativePath.split(/[\\/]/).pop() || open.relativePath
  const runtimeEnvironmentId = open.runtimeEnvironmentId?.trim()
  const command: WindowLayoutCommand = {
    type: 'openEditorTab',
    workspace: open.worktreeId,
    tabId: randomUUID(),
    contentType: 'editor',
    file: {
      filePath: open.filePath,
      relativePath: open.relativePath,
      language: detectLanguage(basename),
      ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {})
    },
    createdAt: Date.now()
  }
  const groupId = host.groupFor(open.worktreeId)
  let reply = await host.applyLayoutCommand(groupId ? { ...command, groupId } : command)
  // The reported group may have closed; retry with main's fallback placement.
  if (!reply.ok && reply.code === 'group_not_found' && groupId) {
    reply = await host.applyLayoutCommand(command)
  }
  if (!reply.ok) {
    if (reply.code === 'host_not_owned') {
      host.openInWindow(open)
      return
    }
    throw new Error(`editor_open_refused: ${reply.code}`)
  }
  const tabId = reply.result.tabId
  if (tabId) {
    host.revealEditorTab?.({ ...open, tabId, frameSeq: reply.frameSeq })
  }
}

export function openEditorFileInWindow(
  notifier: Pick<RuntimeNotifier, 'openFile'> | null | undefined,
  open: EditorFileOpen
): void {
  if (!notifier?.openFile) {
    throw new Error('renderer_unavailable')
  }
  const trailing: [RuntimeFileOpenPosition?, boolean?] = open.preview
    ? [open.position, true]
    : open.position
      ? [open.position]
      : []
  notifier.openFile(
    open.worktreeId,
    open.filePath,
    open.relativePath,
    open.runtimeEnvironmentId,
    open.navigation,
    ...trailing
  )
}
