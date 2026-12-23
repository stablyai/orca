import { resolveRuntimePath } from '../../../../../src/shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../src/shared/file-access/wsl-paths'
import { chatFolderFileReference } from '../../../../../src/shared/native-chat/input/composer/native-chat-mention-folder'
import { nativeChatPathBase } from '../../../../../src/shared/native-chat/file-access/native-chat-path-base'
import { formatNativeChatFileReference } from '../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { mobileStructuredSessionStatusFeed } from '../agent-session/mobile-structured-session-status-feed'
import type { MobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'

/** The `@` reference for a workspace file as a chat's agent resolves it. The host may report the chat's
 *  folder only after the chat opened; until then an absolute path is right whichever folder it is. */
export function mobileNativeChatFileReference(
  path: string,
  source: Pick<MobileNativeChatVisualSource, 'client' | 'sessionId'> | null,
  worktreePath: string | null
): string {
  if (!source?.sessionId || !worktreePath) {
    return formatNativeChatFileReference(path)
  }
  const summary = mobileStructuredSessionStatusFeed(source.client)
    .getSnapshot()
    .get(source.sessionId)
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
