import { createContext, useMemo } from 'react'
import {
  useNativeChatImageRuntimeContext,
  type NativeChatImageRuntimeContext
} from './native-chat-image-runtime-context'
import { useNativeChatFileLinkContext } from '../../links/actions/use-native-chat-file-link-context'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WslMovedProject } from '../../../../../../shared/wsl-move/wsl-moved-project'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'

export type NativeChatMarkdownImageOwner = {
  fileLinkContext: NativeChatFileLinkContext | null
  /** Where the chat's own files are read; a moved chat's stay on this computer, so null there. */
  runtimeContext: NativeChatImageRuntimeContext
  /** A moved chat's workspace files, now on the WSL host its project moved to. */
  movedFiles?: { runtimeContext: RuntimeFileOperationArgs; project: WslMovedProject }
  isVisible: boolean
  sessionId?: string | null
}

export const NativeChatMarkdownImageOwnerContext =
  createContext<NativeChatMarkdownImageOwner | null>(null)

export function useNativeChatTabMarkdownImageOwner(
  tabId: string,
  isVisible: boolean,
  sessionId: string | null,
  target?: RuntimeClientTarget
): NativeChatMarkdownImageOwner {
  const fileLinkContext = useNativeChatFileLinkContext(tabId)
  const runtimeContext = useNativeChatImageRuntimeContext(tabId)
  const project = fileLinkContext?.movedProject
  const chatIsLocal = target?.kind === 'local'
  return useMemo(() => {
    const movedFiles =
      project && chatIsLocal && runtimeContext?.target.kind === 'environment'
        ? { runtimeContext, project }
        : undefined
    return {
      fileLinkContext,
      runtimeContext: movedFiles ? null : runtimeContext,
      ...(movedFiles ? { movedFiles } : {}),
      isVisible,
      sessionId
    }
  }, [fileLinkContext, runtimeContext, isVisible, sessionId, project, chatIsLocal])
}

/** Where the files a transcript names in its workspace are read. */
export function nativeChatWorkspaceFilesContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatImageRuntimeContext {
  return owner?.movedFiles?.runtimeContext ?? owner?.runtimeContext ?? null
}

/** How an image's file opens: paths resolve where its bytes are read, but it opens in the
 *  transcript's own workspace. A group member's folder is only a path base, never a destination. */
export function nativeChatImageFileLinkContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatFileLinkContext | null {
  const runtimeContext = nativeChatWorkspaceFilesContext(owner)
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
