import { useCallback } from 'react'
import { isStructuredAgentId } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { StructuredAgentSessionSendControl } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  structuredAgentSessionMessageSelection,
  structuredAgentSessionSendSelection
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { getStructuredAgentSessionLaunchSelection } from '@/lib/agent-session/launch/structured-agent-session-launch-options'
import type { StructuredAgentSessionLaunchView } from '../../../host-access/use-native-chat-provisional-launch'
import type { useStructuredAgentSessionOptionState } from '../../options/structured/use-structured-agent-session-option-state'

/** What each send carries to a host that takes it: the chat's own model and effort, picks over them. */
export function useStructuredAgentSessionSendOptions(
  sessionId: string,
  agent: string,
  launch: StructuredAgentSessionLaunchView | undefined,
  source: Pick<
    ReturnType<typeof useStructuredAgentSessionOptionState>,
    'optionStateRef' | 'optionView' | 'takesSendOptions' | 'takesSelection'
  >
): () => Pick<StructuredAgentSessionSendControl, 'options' | 'selection' | 'optionsAgent'> {
  const { optionStateRef, optionView, takesSendOptions, takesSelection } = source
  return useCallback(() => {
    if (!takesSendOptions && !takesSelection) {
      return {}
    }
    // Read held picks directly because launch acceptance can precede this render’s props.
    const selection = getStructuredAgentSessionLaunchSelection(sessionId)
    // A pick on its way resolves as the picker shows it.
    const view = optionView(
      optionStateRef.current,
      selection?.seed ?? launch?.seedOptions,
      selection?.explicit ?? launch?.explicitOptions
    )
    const optionsAgent = isStructuredAgentId(agent) ? agent : undefined
    return takesSelection
      ? {
          selection: structuredAgentSessionMessageSelection(view),
          ...(optionsAgent ? { optionsAgent } : {})
        }
      : {
          options: structuredAgentSessionSendSelection(view),
          ...(optionsAgent ? { optionsAgent } : {})
        }
  }, [agent, launch, optionStateRef, optionView, sessionId, takesSendOptions, takesSelection])
}
