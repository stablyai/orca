import { structuredOptionPickIsPending } from '../../../../../../../shared/agent-session/options/selection/structured-agent-session-option-pick-book'
import { useCallback } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isStructuredAgentId } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { StructuredAgentSessionSendControl } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionSendSelection
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { getStructuredAgentSessionLaunchSelection } from '@/lib/agent-session/launch/structured-agent-session-launch-options'
import type { StructuredAgentSessionLaunchView } from '../../../host-access/use-native-chat-provisional-launch'
import type { useStructuredAgentSessionOptionState } from '../../options/structured/use-structured-agent-session-option-state'

/** What each send carries to a host that takes it: the chat's own model and effort, picks over them. */
export function useStructuredAgentSessionSendOptions(
  args: {
    sessionId: string
    agent: string
    target: RuntimeClientTarget
    launch?: StructuredAgentSessionLaunchView
  },
  source: Pick<
    ReturnType<typeof useStructuredAgentSessionOptionState>,
    'optionStateRef' | 'optionView' | 'takesSendOptions' | 'takesSelection'
  >
): () => Pick<StructuredAgentSessionSendControl, 'options' | 'selection' | 'optionsAgent'> {
  const { sessionId, agent, target, launch } = args
  const { optionStateRef, optionView, takesSendOptions, takesSelection } = source
  const remoteSwitchSupported =
    useStructuredAgentSessionHostCapabilityState(
      target.kind === 'local' ? null : target,
      AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
      true
    ) === 'supported'
  const takesOptionsAgent = target.kind === 'local' || remoteSwitchSupported
  return useCallback(() => {
    if (!takesSendOptions && !takesSelection) {
      return {}
    }
    // Read held picks directly because launch acceptance can precede this render’s props.
    const rawSelection = getStructuredAgentSessionLaunchSelection(sessionId)
    const selection =
      rawSelection && (!rawSelection.agent || rawSelection.agent === agent)
        ? rawSelection
        : undefined
    const matchingLaunch = launch && (!launch.agent || launch.agent === agent) ? launch : undefined
    const seed = selection?.seed ?? matchingLaunch?.seedOptions
    const explicit = selection?.explicit ?? matchingLaunch?.explicitOptions
    // A pick on its way resolves as the picker shows it.
    const view = optionView(optionStateRef.current, seed, explicit)
    const optionsAgent = takesOptionsAgent && isStructuredAgentId(agent) ? agent : undefined
    const hasLaunchBase =
      matchingLaunch !== undefined &&
      selection !== undefined &&
      selection.seedPending !== true &&
      ((matchingLaunch.kind === 'new' && selection.seed !== undefined) ||
        selection.explicit?.model !== undefined)
    return takesSelection
      ? {
          ...structuredAgentSessionMessageSendControl(view, hasLaunchBase),
          ...(optionsAgent ? { optionsAgent } : {})
        }
      : {
          options: structuredAgentSessionSendSelection(view),
          ...(optionsAgent ? { optionsAgent } : {})
        }
  }, [
    agent,
    launch,
    optionStateRef,
    optionView,
    sessionId,
    takesOptionsAgent,
    takesSendOptions,
    takesSelection
  ])
}

type ModelWriteSource = Pick<
  ReturnType<typeof useStructuredAgentSessionOptionState>,
  'optionPicks' | 'controller' | 'takesSelection'
>

function structuredAgentSessionModelWritePending(source: ModelWriteSource): boolean {
  return (
    structuredOptionPickIsPending(source.optionPicks.current, 'model') ||
    (!source.takesSelection && source.controller.isPending('model'))
  )
}

/** A model write on its way decides what the next message runs on, so sends wait for it. */
export function useStructuredAgentSessionModelWritePending(
  source: ModelWriteSource
): () => boolean {
  const { optionPicks, controller, takesSelection } = source
  return useCallback(
    () => structuredAgentSessionModelWritePending({ optionPicks, controller, takesSelection }),
    [controller, optionPicks, takesSelection]
  )
}
