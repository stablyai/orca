import { useCallback } from 'react'
import {
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../../../../src/shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../src/shared/file-access/wsl-paths'
import { chatFolderFileReference } from '../../../../../src/shared/native-chat/input/composer/native-chat-mention-folder'
import { nativeChatPathBase } from '../../../../../src/shared/native-chat/file-access/native-chat-path-base'
import { formatNativeChatFileReference } from '../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { mobileStructuredSessionStatusFeed } from '../agent-session/mobile-structured-session-status-feed'
import type { MobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'

/** The `@` reference for a workspace file as a chat's agent resolves it. The phone never learns which
 *  folder a terminal's agent runs in, and a structured chat's host may report it only after the chat
 *  opened; an absolute path is right whichever folder it is. */
export function mobileNativeChatFileReference(
  path: string,
  source: Pick<MobileNativeChatVisualSource, 'client' | 'sessionId'> | null,
  worktreePath: string | null
): string {
  if (!worktreePath) {
    return formatNativeChatFileReference(path)
  }
  const summary = source?.sessionId
    ? mobileStructuredSessionStatusFeed(source.client).getSnapshot().get(source.sessionId)
    : undefined
  // An agent inside WSL can't read the UNC form of its workspace.
  if (!summary && !isWslUncPath(worktreePath)) {
    return formatNativeChatFileReference(resolveRuntimePath(worktreePath, path))
  }
  const pathBase = nativeChatPathBase(worktreePath, summary?.launchDirectory)
  return (
    (pathBase ? chatFolderFileReference(path, worktreePath, pathBase) : undefined) ??
    formatNativeChatFileReference(path)
  )
}

/** The other way: a path in the chat's text as its workspace names it; null outside the workspace. */
export function useWorkspaceRelativeChatPath(
  worktreePath: string | null,
  pathBase: string | null
): (path: string) => string | null {
  return useCallback(
    (path) =>
      worktreePath
        ? relativePathInsideRoot(worktreePath, resolveRuntimePath(pathBase ?? worktreePath, path))
        : path,
    [pathBase, worktreePath]
  )
}
