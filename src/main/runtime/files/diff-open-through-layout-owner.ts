// A host with no window opens a diff in main's layout, as it does a file; a window keeps drawing its own.

import { randomUUID } from 'node:crypto'
import { detectLanguage } from '../../../shared/editor-language/editor-language-detect'
import { diffEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import { windowOwns } from '../session-tabs/person/person-workspace-target'
import type { RuntimeFileCommandHost } from './file-command-host'
import { isChatScratchWorktreeId } from './chat-scratch-file-root'

type DiffOpenHost = {
  getNotifier(): Pick<RuntimeNotifier, 'openDiff'> | null | undefined
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
  groupFor: (worktreeId: string) => string | undefined
  publishHeadlessTabs: (worktreeId: string) => void
}

export function createRuntimeDiffOpener(host: DiffOpenHost): RuntimeFileCommandHost['openDiff'] {
  return async (
    worktreeId,
    filePath,
    relativePath,
    staged,
    runtimeEnvironmentId,
    navigation,
    oldPath
  ) => {
    if (isChatScratchWorktreeId(worktreeId)) {
      throw new Error('chat_scratch_not_openable')
    }
    const notifier = windowOwns(worktreeId) ? host.getNotifier() : null
    if (notifier?.openDiff) {
      notifier.openDiff(
        worktreeId,
        filePath,
        relativePath,
        staged,
        runtimeEnvironmentId,
        navigation,
        ...(oldPath ? ([oldPath] as const) : [])
      )
      return
    }
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      throw new Error('renderer_unavailable')
    }
    const diffSource = staged ? 'staged' : 'unstaged'
    const environment = runtimeEnvironmentId?.trim()
    const command: WindowLayoutCommand = {
      type: 'openEditorTab',
      workspace: worktreeId,
      tabId: randomUUID(),
      fileId: diffEditorFileId(worktreeId, diffSource, relativePath, environment),
      contentType: 'diff',
      view: {
        view: {
          mode: 'diff',
          diffSource,
          ...(staged && oldPath ? { branchOldPath: oldPath } : {})
        },
        file: {
          worktreeId,
          filePath,
          relativePath,
          language: detectLanguage(relativePath),
          ...(environment ? { runtimeEnvironmentId: environment } : {})
        }
      },
      createdAt: Date.now()
    }
    const groupId = host.groupFor(worktreeId)
    let reply = await host.applyLayoutCommand(groupId ? { ...command, groupId } : command)
    // The reported group may have closed; retry with main's fallback placement.
    if (!reply.ok && reply.code === 'group_not_found' && groupId) {
      reply = await host.applyLayoutCommand(command)
    }
    if (!reply.ok) {
      throw new Error(
        reply.code === 'host_not_owned'
          ? 'renderer_unavailable'
          : `diff_open_refused: ${reply.code}`
      )
    }
    host.publishHeadlessTabs(worktreeId)
  }
}
