import { createContext } from 'react'
import { isWorktreeConnectionResolved } from '@/lib/workspace/ownership/connection-context'
import { createTerminalPathExistenceBatch } from '@/components/terminal-pane/links/files/terminal-path-existence-batch'
import {
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget,
  type FileLinkHost,
  type FileLinkPathExistence,
  type FileLinkTarget
} from '@/components/terminal-pane/links/files/terminal-file-link-target'
import {
  checkHostFileLinkTargetExistsBatched,
  isHostPathOutsideWorkspace
} from '@/components/terminal-pane/links/files/terminal-host-file-link-existence'
import { getTerminalFileContext } from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { isWindowsFileLinkHost } from '../../../../../../shared/file-links/file-uri-path'
import {
  createNativeChatFileLinkChecker,
  type NativeChatFileLinkExistence
} from '../../../../../../shared/native-chat/file-access/native-chat-file-link-existence'
import {
  isWslMovedChatPathKnown,
  wslMovedChatPathText,
  type WslMovedChatFolder
} from './wsl-moved-chat-folder'
import { nativeChatRootName } from '../../../../../../shared/native-chat/file-access/native-chat-root-name'

export const NativeChatFileLinkExistenceContext = createContext<NativeChatFileLinkExistence | null>(
  null
)

export type NativeChatFileLinkHost = FileLinkHost & {
  /** The workspace's SSH connection; undefined while the store cannot name its host yet. */
  connectionId: string | null | undefined
  /** The chat ran here before its project moved: its Windows paths are checked at their Linux ones. */
  wslMove?: WslMovedChatFolder
}

export function createNativeChatFileLinkExistence(
  host: NativeChatFileLinkHost,
  pathExists: FileLinkPathExistence = createTerminalPathExistenceBatch()
): NativeChatFileLinkExistence {
  // Why: until an SSH workspace's connection is known, an unrouted check would stat this machine (#6648).
  const hostUnresolved =
    host.connectionId === undefined && !isWorktreeConnectionResolved(host.worktreeId)
  const isHostUnresolved = (target: FileLinkTarget): boolean =>
    !target.fileContext.sourceHostResolved ||
    (hostUnresolved && !target.fileContext.connectionId && !target.isRemoteRuntimePath)

  const checker = createNativeChatFileLinkChecker<FileLinkTarget>({
    lookup: (link) => {
      const target = resolveFileLinkTarget(
        host.wslMove
          ? { ...link, pathText: wslMovedChatPathText(link.pathText, host.wslMove) }
          : link,
        host
      )
      if (target && !isWslMovedChatPathKnown(target.absolutePath, host.wslMove)) {
        return { kind: 'plain' }
      }
      if (target?.isKnownWorktreeRoot) {
        return { kind: 'linked' }
      }
      // Why: chat checks without a click, so a network share outside the workspace is never asked about.
      if (!target || isHostUnresolved(target) || !mayCheckFileLinkTargetUnprompted(target, host)) {
        return { kind: 'plain' }
      }
      return { kind: 'ask', key: target.cacheKey, target }
    },
    ask: async (target) => {
      // Held targets can become ambiguous or move hosts; recheck ownership before each retry.
      const current = getTerminalFileContext(
        host.worktreeId,
        host.worktreePath,
        host.runtimeEnvironmentId,
        host.hostId
      )
      if (
        !current.sourceHostResolved ||
        current.connectionId !== target.fileContext.connectionId ||
        runtimeTargetEnvironmentId(current.target) !==
          runtimeTargetEnvironmentId(target.fileContext.target)
      ) {
        throw new Error('The workspace host changed or could not be determined')
      }
      if (isHostPathOutsideWorkspace(target)) {
        // Why: a paired-host path outside the workspace must ask its host, never stat this machine.
        return checkHostFileLinkTargetExistsBatched(target, { filesOnly: true })
      }
      return pathExists(target.fileContext, target.absolutePath, target.isRemoteRuntimePath)
    }
  })
  return {
    ...checker,
    windowsHost: host.wslMove
      ? isWindowsFileLinkHost(host.wslMove.oldRoot, host.wslMove.oldRoot)
      : isWindowsFileLinkHost(host.cwd ?? host.worktreePath, host.worktreePath),
    rootName: nativeChatRootName(host.cwd ?? host.worktreePath)
  }
}
