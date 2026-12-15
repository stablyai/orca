import { useMemo, useRef, type ReactNode } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatTranscriptScope } from '../../native-chat-transcript-scope'
import { NativeChatLinkProviders } from '../../links/actions/NativeChatLinkProviders'
import { useNativeChatLinkActions } from '../../links/actions/use-native-chat-link-actions'
import { useNativeChatFileLinkExistence } from '../../links/actions/use-native-chat-file-link-existence'
import {
  FILE_LINK_CONTEXT_INPUT_KEYS,
  createNativeChatFileLinkContextSelector
} from '../../links/actions/native-chat-file-link-context'
import { createNativeChatImageRuntimeContextSelector } from '../../media/images/native-chat-image-runtime-context'

/** A worker may have no tab, or belong to a different workspace or paired server. */
export function NativeChatCodexWorkerScope({
  sessionId,
  target,
  worktreeId = null,
  isVisible,
  children
}: {
  sessionId: string
  target: RuntimeClientTarget | null
  worktreeId?: string | null
  isVisible: boolean
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const executionHostId = target ? getRuntimeTargetHostId(target) : undefined
  const selectFiles = useMemo(
    () => createNativeChatFileLinkContextSelector('', worktreeId, executionHostId),
    [worktreeId, executionHostId]
  )
  const selectImages = useMemo(
    () => createNativeChatImageRuntimeContextSelector('', worktreeId, executionHostId),
    [worktreeId, executionHostId]
  )
  const { files, images } = useAppStoreFields(
    [
      ...FILE_LINK_CONTEXT_INPUT_KEYS,
      'tabsByWorktree',
      'unifiedTabsByWorktree',
      'structuredSessionLaunchDirectoryByTabId',
      'sshConnectionStates',
      'sshStateByEnvironment'
    ],
    useShallow((state) => ({ files: selectFiles(state), images: selectImages(state) }))
  )
  const resolved =
    target &&
    files &&
    images &&
    runtimeTargetEnvironmentId(target) === files.runtimeEnvironmentId &&
    runtimeTargetEnvironmentId(images.target) === files.runtimeEnvironmentId &&
    images.worktreePath === files.worktreePath
  const fileLinkContext = resolved ? files : null
  const existence = useNativeChatFileLinkExistence(fileLinkContext, isVisible)
  const links = useNativeChatLinkActions(fileLinkContext, root, { sessionId, isVisible })
  const image = useMemo(
    () => ({
      fileLinkContext,
      runtimeContext: resolved ? images : null,
      sessionId,
      isVisible
    }),
    [fileLinkContext, resolved, images, sessionId, isVisible]
  )
  const visualOwner = useMemo(
    () => (resolved && worktreeId && target ? { target, worktreeId, sessionId } : null),
    [resolved, target, worktreeId, sessionId]
  )
  return (
    <NativeChatTranscriptScope value={{ visualOwner, image, existence }}>
      <NativeChatLinkProviders links={links}>
        <div ref={root} className="contents">
          {children}
        </div>
        {links.linkActionRequest ? (
          <LinkActionPopover request={links.linkActionRequest} onClose={links.closeLinkActions} />
        ) : null}
      </NativeChatLinkProviders>
    </NativeChatTranscriptScope>
  )
}
