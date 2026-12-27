import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { nativeChatPreferenceFor } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  chatProviderAgents,
  useHostStructuredAgentsVersion
} from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { recomputeOn } from '@/lib/recompute-on'
import {
  agentLaunchRouteStoreFor,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  readChatProgram,
  resolveChatProgramContext
} from '@/lib/agent-session/launch/inventory/host-chat-program'
import { useChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { relearnHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useAppStore } from '@/store'
import { readNativeDetectedAgents } from '@/store/slices/agent-inventory/local-detected-agent-store-state'
import type { AgentSurface } from './use-onboarding-flow-types'
import { appStoreActions } from '@/store/actions'

type AgentSurfaceArgs = {
  settings: GlobalSettings | null
  /** A past run already saved a surface; otherwise Chat is the recommended default. */
  surfaceChosen: boolean
  selectedAgent: TuiAgent | null
  agentInteractedRef: { readonly current: boolean }
  setSelectedAgent: Dispatch<SetStateAction<TuiAgent | null>>
}

// Chat runs on this computer's own host, whatever runtime its workspaces use.
const CHAT_HOST: ProspectiveWorkspace = { kind: 'floating' }

/** Which agents can open as a chat on this computer, and which of those it can run now. */
export function useChatAgentDetection() {
  const refreshNativeDetectedAgents = appStoreActions.refreshNativeDetectedAgents
  const refreshLocalAgents = appStoreActions.refreshDetectedAgents
  const nativeDetected = useAppStore(readNativeDetectedAgents)
  const hostAgentsVersion = useHostStructuredAgentsVersion()
  useChatProgramFacts(CHAT_HOST)
  useEffect(() => {
    // Chat UI may still be off, so the background sync has not asked the local host yet.
    void relearnHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, null, undefined)
  }, [])
  const refreshDetectedAgents = useCallback(
    (...args: Parameters<typeof refreshLocalAgents>) => {
      const refresh = refreshLocalAgents(...args)
      // Joins the refresh on native hosts; under WSL it re-reads the separate native inventory.
      void refreshNativeDetectedAgents()
      return refresh
    },
    [refreshLocalAgents, refreshNativeDetectedAgents]
  )
  // Claude and Codex, then the agents this computer's host registered for chat.
  const chatAgents = recomputeOn([hostAgentsVersion], () =>
    chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined)
  )
  // Custom commands and downloaded runtimes can run Chat without a CLI on PATH.
  const chatReady = useAppStoreWithHostStatuses((appState, statuses) => {
    const state = agentLaunchRouteStoreFor(appState, statuses)
    const context = resolveChatProgramContext(state, CHAT_HOST)
    return chatAgents
      .filter((agent) => readChatProgram(statuses, agent, context, nativeDetected) === 'available')
      .join(',')
  })
  // Chat never runs in WSL, so only native installs count; null while detection is pending.
  const chatDetected =
    nativeDetected === null
      ? null
      : chatAgents.filter(
          (agent) => nativeDetected.includes(agent) || chatReady.split(',').includes(agent)
        )
  return { chatAgents, chatDetected, refreshDetectedAgents }
}

export function useOnboardingAgentSurface({
  settings,
  surfaceChosen,
  selectedAgent,
  agentInteractedRef,
  setSelectedAgent
}: AgentSurfaceArgs) {
  // Unchosen, a first run recommends Chat; a replay reflects the saved Chat UI setting.
  const [choice, setAgentSurface] = useState<AgentSurface | null>(null)
  const agentSurface: AgentSurface =
    choice ?? (!surfaceChosen || settings?.agentDefaultSurface === 'chat' ? 'chat' : 'terminal')

  const { chatAgents, chatDetected, refreshDetectedAgents } = useChatAgentDetection()
  const chatSettings = {
    agentDefaultSurface: 'chat' as const,
    nativeChatProviders: settings?.nativeChatProviders
  }
  const selectedAgentOpensAsChat =
    selectedAgent !== null &&
    chatDetected?.includes(selectedAgent) === true &&
    nativeChatPreferenceFor(chatSettings, selectedAgent)
  const installedChatAgent = chatAgents.find(
    (agent) => chatDetected?.includes(agent) && nativeChatPreferenceFor(chatSettings, agent)
  )

  // A replay's saved agent stays put until the person picks Chat again.
  const pickChatAgent = choice === 'chat' || (choice === null && !surfaceChosen)
  useEffect(() => {
    if (
      pickChatAgent &&
      !agentInteractedRef.current &&
      !selectedAgentOpensAsChat &&
      installedChatAgent
    ) {
      setSelectedAgent(installedChatAgent)
    }
  }, [
    pickChatAgent,
    agentInteractedRef,
    installedChatAgent,
    selectedAgentOpensAsChat,
    setSelectedAgent
  ])

  return { agentSurface, setAgentSurface, chatAgents, chatDetected, refreshDetectedAgents }
}
