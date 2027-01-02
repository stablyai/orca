import { useCallback, useRef, useState } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { workspaceHomeSessionId } from '#shared/bots/work/workspace-agent-resolution'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { useStructuredAgentSession } from './session/structured/use-structured-agent-session'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useNativeChatQuestionAnswerDraftCleanup } from './prompts/native-chat-question-answer-draft'
import { nativeChatQueueFollowUps } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { botQueueFollowUps } from '#shared/bots/settings/bot-follow-up-behavior'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatTabVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNativeChatRewindHost } from './messages/actions/use-native-chat-rewind-host'
import {
  EMPTY_STRUCTURED_AGENT_SESSION_HOST_EXECUTION,
  structuredAgentSessionHostExecutionArgs,
  useStructuredAgentSessionHostExecution,
  type StructuredAgentSessionHostExecution
} from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import { runtimeEnvironmentLifetime } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

type ObservedStructuredProvider = {
  scope: AbortSignal | 'local'
  sessionId: string
  agent: AgentType
  providerSwitchedAtFence: number
}

type ResolvedStructuredSessionProvider = {
  agent: AgentType
  switchFence: number | null
  statusSuperseded: boolean
}

/** Higher switch fence wins, status wins ties, missing status keeps the observed agent, and absent evidence falls back to matching Home then tab. */
function resolveStructuredSessionProvider(input: {
  statusAgent: AgentType | null
  statusSwitchFence: number | null
  observed: Pick<ObservedStructuredProvider, 'agent' | 'providerSwitchedAtFence'> | null
  homeAgent: AgentType | null
  tabAgent: AgentType
}): ResolvedStructuredSessionProvider {
  if (input.statusAgent !== null) {
    if (
      input.statusSwitchFence !== null &&
      input.observed !== null &&
      input.observed.providerSwitchedAtFence > input.statusSwitchFence
    ) {
      return {
        agent: input.observed.agent,
        switchFence: input.observed.providerSwitchedAtFence,
        statusSuperseded: true
      }
    }
    return {
      agent: input.statusAgent,
      switchFence: input.statusSwitchFence,
      statusSuperseded: false
    }
  }
  if (input.observed !== null) {
    return {
      agent: input.observed.agent,
      switchFence: input.observed.providerSwitchedAtFence,
      statusSuperseded: false
    }
  }
  return {
    agent: input.homeAgent ?? input.tabAgent,
    switchFence: null,
    statusSuperseded: false
  }
}

export function resolveStructuredSessionActiveAgent(
  input: Parameters<typeof resolveStructuredSessionProvider>[0]
): AgentType {
  return resolveStructuredSessionProvider(input).agent
}

function resolveStructuredSessionHostExecution(
  hostExecution: StructuredAgentSessionHostExecution,
  statusSuperseded: boolean
): StructuredAgentSessionHostExecution {
  return statusSuperseded ? EMPTY_STRUCTURED_AGENT_SESSION_HOST_EXECUTION : hostExecution
}

export function useNativeChatStructuredSessionController(
  props: Omit<NativeChatStructuredViewProps, 'mode'>,
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
) {
  // The host's own word on whether the provider child has answered startup yet.
  const rawHostExecution = useStructuredAgentSessionHostExecution(props.sessionId, props.target)
  const machineScope =
    props.target.kind === 'environment'
      ? runtimeEnvironmentLifetime(props.target.environmentId).signal
      : 'local'
  const [observedProvider, setObservedProvider] = useState<ObservedStructuredProvider | null>(null)
  const onProviderObserved = useCallback(
    (agent: AgentType, providerSwitchedAtFence: number) => {
      if (machineScope !== 'local' && machineScope.aborted) {
        return
      }
      setObservedProvider((previous) => {
        const sameScope =
          previous !== null &&
          previous.scope === machineScope &&
          previous.sessionId === props.sessionId
        if (sameScope && providerSwitchedAtFence < previous.providerSwitchedAtFence) {
          return previous
        }
        if (
          sameScope &&
          providerSwitchedAtFence === previous.providerSwitchedAtFence &&
          previous.agent === agent
        ) {
          return previous
        }
        return { scope: machineScope, sessionId: props.sessionId, agent, providerSwitchedAtFence }
      })
    },
    [machineScope, props.sessionId]
  )
  const scopedObserved =
    observedProvider &&
    observedProvider.scope === machineScope &&
    (machineScope === 'local' || !machineScope.aborted) &&
    observedProvider.sessionId === props.sessionId
      ? observedProvider
      : null
  const visualOwner = useNativeChatTabVisualOwner(props.target, props.sessionId, props.tabId)
  const chatBot = useBotForChat(visualOwner)
  const homeAgent =
    chatBot && workspaceHomeSessionId(chatBot, visualOwner?.worktreeId) === props.sessionId
      ? chatBot.agent
      : null
  const provider = resolveStructuredSessionProvider({
    statusAgent: rawHostExecution.agent,
    statusSwitchFence: rawHostExecution.providerSwitchedAtFence,
    observed: scopedObserved,
    homeAgent,
    tabAgent: props.agent
  })
  const activeAgent = provider.agent
  const hostExecution = resolveStructuredSessionHostExecution(
    rawHostExecution,
    provider.statusSuperseded
  )
  const activeProps = activeAgent === props.agent ? props : { ...props, agent: activeAgent }
  const paneKey = chatPaneKey(props.sessionId)
  const isBotChat = chatBot !== null
  // Chat-wide preference, or the bots' own in a bot's chat; an alternate send flips it for one message.
  const queueFollowUps = useAppStoreKey('settings', (settings) =>
    isBotChat ? botQueueFollowUps(settings) : nativeChatQueueFollowUps(settings)
  )
  const composerRef = useRef<NativeChatComposerHandle>(null)
  // Paste target while a question card replaces the composer.
  const questionAnswerInputRef = useRef<HTMLTextAreaElement>(null)
  const { rewindHost, focusComposer } = useNativeChatRewindHost(activeProps, composerRef)
  const controller = useStructuredAgentSession({
    ...activeProps,
    // Why: Stop and a queued card's Edit give text back to the conversation's draft, as the composer keeps it.
    composerScopeKey: structuredAgentSessionDraftScopeKey(props.sessionId),
    queueFollowUps,
    ...structuredAgentSessionHostExecutionArgs(hostExecution),
    providerSwitchFence: provider.switchFence,
    onProviderObserved,
    rewind: rewindHost,
    holdsStreamedReply: true,
    transportEnabled: provisionalLaunch.transportEnabled,
    ...(provisionalLaunch.launch ? { launch: provisionalLaunch.launch } : {})
  })
  useNativeChatQuestionAnswerDraftCleanup(props.sessionId, props.target, controller)
  return {
    hostExecution,
    activeAgent,
    providerSwitchFence: provider.switchFence,
    paneKey,
    composerRef,
    questionAnswerInputRef,
    focusComposer,
    controller
  }
}
