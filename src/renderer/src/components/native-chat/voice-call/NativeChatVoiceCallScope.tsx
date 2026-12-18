import { useMemo, type ReactNode } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatVoiceCallContext } from './native-chat-voice-call-context'
import { useNativeChatVoiceCall } from './use-native-chat-voice-call'

/** Gives a structured chat's composer its voice call. A Claude chat's call is Claude Code's own
 *  `/voice call`, so it needs the workspace its tab sits in. */
export function NativeChatVoiceCallScope({
  pane,
  controller,
  transport,
  children
}: {
  pane: Pick<NativeChatStructuredViewProps, 'tabId' | 'agent'>
  controller: Pick<
    Parameters<typeof useNativeChatVoiceCall>[1],
    'isWorking' | 'messages' | 'submissions'
  >
  transport: Pick<NativeChatStructuredComposerTransport, 'sessionId' | 'send'>
  children: ReactNode
}): React.JSX.Element {
  const { sessionId } = transport
  const { tabId, agent } = pane
  const worktreeId = useAppStoreKey('unifiedTabsByWorktree', (tabsByWorktree) =>
    agent === 'claude'
      ? ownWorkspaceKeys(tabsByWorktree).find((id) =>
          tabsByWorktree[id]?.some((tab) => tab.id === tabId)
        )
      : undefined
  )
  const cliTarget = useMemo(
    () => (worktreeId ? { tabId, worktreeId, sessionId } : null),
    [tabId, worktreeId, sessionId]
  )
  const voiceCall = useNativeChatVoiceCall(
    sessionId,
    {
      isWorking: controller.isWorking,
      messages: controller.messages,
      submissions: controller.submissions,
      send: (text) => transport.send(text, [])
    },
    cliTarget
  )
  return (
    <NativeChatVoiceCallContext.Provider value={voiceCall}>
      {children}
    </NativeChatVoiceCallContext.Provider>
  )
}
