import { useMemo } from 'react'
import { useNewChatOptionSnapshot } from '@/components/native-chat/session/options/structured/use-new-chat-option-snapshot'
import { sayNativeChatSessionOptionTranslated as say } from '@/components/native-chat/session/options/controls/native-chat-session-option-labels-text'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { structuredAgentAcceptsImages } from '#shared/agent-session/options/structured-agent-image-support'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sortNativeChatSessionOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import type { StartPagePlacementArgs } from './use-start-page-placement'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

/** What the chat this page would open starts with; nothing for a terminal. */
export function useStartPageChat({
  scope,
  agent,
  choice,
  readPickerInputs,
  worktreeId
}: {
  scope: string | undefined
  agent: TuiAgent | null
  choice: AgentLaunchChoice | undefined
  readPickerInputs: StartPagePlacementArgs['readPickerInputs']
  worktreeId: string | undefined
}): { takesImages: boolean; modelPill: { model: string; options: string } | undefined } {
  useUiLanguageRevision(!!scope)
  const chatAgent = scope && choice?.route === 'structured-native-chat' ? agent : null
  const picks = useMemo(() => {
    if (!chatAgent) {
      return undefined
    }
    const { launchInputs } = readPickerInputs()
    return launchInputs?.chatSessionOptions ?? launchInputs?.sessionOptions
  }, [chatAgent, readPickerInputs])
  const { target, snapshot } = useNewChatOptionSnapshot({
    scope,
    agent: chatAgent,
    picks,
    executionHostId: choice?.executionHostId,
    worktreeId
  })
  const hostAgent = useHostStructuredAgent(target ?? LOCAL, chatAgent ?? '')
  const model = snapshot.find(({ category }) => category === 'model')
  return {
    takesImages: chatAgent !== null && structuredAgentAcceptsImages(hostAgent, chatAgent),
    modelPill:
      chatAgent && model
        ? {
            model: nativeChatModelPillLabel(model, say, structuredAgentLabel(chatAgent)),
            options: nativeChatOptionValuesLabel(
              sortNativeChatSessionOptions(snapshot).filter(({ id }) => id !== 'interactionMode'),
              say
            )
          }
        : undefined
  }
}
