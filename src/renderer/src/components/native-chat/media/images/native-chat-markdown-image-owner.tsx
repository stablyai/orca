import { createContext, useMemo } from 'react'
import {
  useNativeChatImageRoute,
  type NativeChatImageRuntimeContext
} from './native-chat-image-runtime-context'
import { useNativeChatFileLinkContext } from '../../links/actions/use-native-chat-file-link-context'
import { useWslMovedChatFileLinkContext } from '../../links/actions/wsl-moved-chat-file-link-context'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'

export type NativeChatMarkdownImageOwner = {
  fileLinkContext: NativeChatFileLinkContext | null
  /** Its project's files are on the host the project moved to; the chat itself still runs here. */
  wslMovedFileLinkContext?: NativeChatFileLinkContext | null
  /** Where the chat's own files are read; null for a moved chat, whose project files are `movedFiles`. */
  runtimeContext: NativeChatImageRuntimeContext
  /** No place still loading can supply the files these contexts lack; absent where not tracked. */
  filesUnreachable?: boolean
  /** Absent while the moved project's host does not list it. */
  movedFiles?: RuntimeFileOperationArgs
  isVisible: boolean
  sessionId?: string | null
}

export const NativeChatMarkdownImageOwnerContext =
  createContext<NativeChatMarkdownImageOwner | null>(null)

export function useNativeChatTabMarkdownImageOwner(
  tabId: string,
  isVisible: boolean,
  sessionId: string | null
): NativeChatMarkdownImageOwner {
  const fileLinkContext = useNativeChatFileLinkContext(tabId)
  const wslMovedFileLinkContext = useWslMovedChatFileLinkContext(tabId)
  const route = useNativeChatImageRoute(tabId)
  const movedFiles = useMovedFilesContext(wslMovedFileLinkContext)
  const ownContext = wslMovedFileLinkContext || route === 'unreachable' ? null : route
  const hostsLoaded = useAppStoreKey('runtimeEnvironmentCatalogHydrated')
  const filesUnreachable = wslMovedFileLinkContext
    ? hostsLoaded && isWslMovedChatPlaceSettled(wslMovedFileLinkContext)
    : route === 'unreachable'
  return useMemo(
    () => ({
      fileLinkContext,
      wslMovedFileLinkContext,
      runtimeContext: ownContext,
      filesUnreachable,
      movedFiles,
      isVisible,
      sessionId
    }),
    [
      fileLinkContext,
      wslMovedFileLinkContext,
      ownContext,
      filesUnreachable,
      movedFiles,
      isVisible,
      sessionId
    ]
  )
}

/** Its host is no longer registered, deleted the project, or lists it without the old folder. */
function isWslMovedChatPlaceSettled(moved: NativeChatFileLinkContext): boolean {
  const { runtimeEnvironmentId, wslMove } = moved
  return (
    runtimeEnvironmentId === null ||
    wslMove?.isProjectListed === true ||
    wslMove?.isProjectDeleted === true
  )
}

function useMovedFilesContext(
  moved: NativeChatFileLinkContext | null
): RuntimeFileOperationArgs | undefined {
  const environmentId = moved?.wslMove?.isProjectListed ? moved.runtimeEnvironmentId : null
  const revision = useAppStoreKey('runtimeEnvironments', (environments) => {
    const host = environmentId ? environments.find(({ id }) => id === environmentId) : undefined
    return host?.pairingRevision ?? host?.createdAt
  })
  const { worktreeId, worktreePath } = moved ?? {}
  return useMemo(
    () =>
      environmentId && worktreeId && worktreePath
        ? {
            target: runtimeTargetForOwnerEnvironment(environmentId),
            worktreeId,
            worktreePath,
            expectedExecutionHostId: 'local',
            expectedEnvironmentPairingRevision: revision
          }
        : undefined,
    [environmentId, worktreeId, worktreePath, revision]
  )
}

/** Where the files a transcript names are read. */
export function nativeChatTranscriptFilesContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatImageRuntimeContext {
  return owner?.movedFiles ?? owner?.runtimeContext ?? null
}

/** How a file a transcript names opens: a moved chat's on its host, any other as its images do. */
export function nativeChatTranscriptFileLinkContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatFileLinkContext | null {
  return owner?.movedFiles
    ? (owner.wslMovedFileLinkContext ?? null)
    : nativeChatImageFileLinkContext(owner)
}

/** How an image's file opens: paths resolve where its bytes are read, but it opens in the
 *  transcript's own workspace. A group member's folder is only a path base, never a destination. */
export function nativeChatImageFileLinkContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatFileLinkContext | null {
  const runtimeContext = owner?.runtimeContext
  const fileLinkContext = owner?.fileLinkContext
  if (!runtimeContext?.worktreePath || !fileLinkContext) {
    return null
  }
  if (runtimeContext.worktreeId && runtimeContext.worktreeId !== fileLinkContext.worktreeId) {
    return { ...fileLinkContext, pathBase: runtimeContext.worktreePath }
  }
  return {
    ...fileLinkContext,
    worktreePath: runtimeContext.worktreePath,
    runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeContext.target)
  }
}
