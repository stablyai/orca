import { useContext, useEffect, useSyncExternalStore } from 'react'

import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import type { DocumentCodeBlockRenderer } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { recomputeOn } from '@/lib/recompute-on'
import {
  hostA2uiSurfacesValue,
  hostA2uiSurfacesVersion,
  readHostA2uiSurfaces,
  subscribeHostA2uiSurfaces
} from '@/store/native-chat/remote-host-a2ui-surfaces'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNativeChatVisualMarkdownExtension } from '../media/visuals/native-chat-visual-markdown-extension'
import { useNativeChatA2uiMarkdownExtension } from '../media/a2ui/native-chat-a2ui-markdown-extension'

/** A transcript row's per-message extensions, stable so streaming never remounts a mounted frame or surface. */
export function useExtensions(
  messageId: string | undefined,
  renderCodeBlock: DocumentCodeBlockRenderer | undefined
): {
  visualExtension: CommentMarkdownExtension | undefined
  a2uiExtension: CommentMarkdownExtension | undefined
} {
  const visualExtension = useNativeChatVisualMarkdownExtension(messageId)
  // Opt-in per client or per host: the local switch renders this client's sessions, and a
  // remote session renders under its host's own gate — the switch that stored it writes there.
  const owner = useContext(NativeChatVisualOwnerContext)
  const environmentId = owner?.target.kind === 'environment' ? owner.target.environmentId : null
  const hostGateVersion = useSyncExternalStore(subscribeHostA2uiSurfaces, hostA2uiSurfacesVersion)
  const remoteEnabled = recomputeOn([hostGateVersion], () =>
    environmentId === null ? undefined : hostA2uiSurfacesValue(environmentId)
  )
  useEffect(() => {
    if (environmentId !== null && remoteEnabled === undefined) {
      void readHostA2uiSurfaces(environmentId)
    }
  }, [environmentId, remoteEnabled])
  // Opt-in: only `=== true` adds the a2ui extension, so an absent or false setting leaves
  // fences as plain code blocks.
  const localEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatA2uiSurfaces === true
  )
  // Ownership selects the gate: a local session renders under the client's switch; an
  // environment-owned session renders under the host's own gate — the switch that stored it
  // writes there, and a local true must not override the host's explicit false.
  const a2uiExtension = useNativeChatA2uiMarkdownExtension(
    messageId,
    renderCodeBlock,
    environmentId === null ? localEnabled : remoteEnabled === true
  )
  return { visualExtension, a2uiExtension }
}
