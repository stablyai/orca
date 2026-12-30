import { useMemo } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { nativeChatPreferenceFor } from '../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  chatProviderAgents,
  useHostStructuredAgentsVersion
} from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { recomputeOn } from '@/lib/recompute-on'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SkillDiscoveryTarget } from '../../../../../shared/skills/discovery/skills'
import { bundledSkillTargetKey } from '@/lib/skills/runtime/bundled-skill-target'
import { resolveOnboardingSkillScope } from '@/lib/skills/runtime/onboarding-skill-scope'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveProjectSkillRuntime } from './useActiveProjectSkillRuntime'

const LOCAL_RUNTIME = { kind: 'local' } as const
const HOST_DISCOVERY = { runtime: 'host' } as const

/** Onboarding's chat choice runs on this computer, independently of the selected project's terminal runtime. */
export function useOnboardingSkillRuntime() {
  const project = useActiveProjectSkillRuntime()
  const selected = useAppStoreKey('settings', (settings) => settings?.defaultTuiAgent)
  const selectedAgent = selected && selected !== 'blank' ? selected : undefined
  const chatRequested = useAppStoreKey('settings', (settings) =>
    selectedAgent
      ? nativeChatPreferenceFor(settings, selectedAgent)
      : settings?.agentDefaultSurface === 'chat'
  )
  const hostAgentsVersion = useHostStructuredAgentsVersion()
  const desktopChatRequested = chatRequested && !isWebClientLocation()
  const chatSupported =
    !selectedAgent ||
    recomputeOn([hostAgentsVersion], () =>
      chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).includes(selectedAgent)
    )
  const waitingForChatCatalog =
    desktopChatRequested &&
    !chatSupported &&
    recomputeOn([hostAgentsVersion], () =>
      readHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, undefined)
    ) === undefined
  const chat = desktopChatRequested && (chatSupported || waitingForChatCatalog)
  const { agent, target } = useMemo(
    () =>
      resolveOnboardingSkillScope({
        selectedAgent,
        chat,
        waitingForChatCatalog,
        projectTarget: project.bundledSkillTarget
      }),
    [chat, project.bundledSkillTarget, selectedAgent, waitingForChatCatalog]
  )
  const runtimeTarget: RuntimeClientTarget | null = chat
    ? LOCAL_RUNTIME
    : project.discoveryRuntimeTarget
  const discoveryTarget: SkillDiscoveryTarget | undefined = chat
    ? HOST_DISCOVERY
    : project.discoveryTarget
  return {
    ...project,
    ...(chat
      ? {
          projectRuntime: undefined,
          agentRuntime: undefined,
          terminalShellOverride: undefined,
          installDisabledReason: null
        }
      : {}),
    bundledSkillTarget: target,
    discoveryTarget,
    discoveryRuntimeTarget: runtimeTarget,
    agent,
    enabled: !waitingForChatCatalog,
    setupKey: `${waitingForChatCatalog ? 'waiting' : chat ? 'chat' : 'terminal'}:${target ? bundledSkillTargetKey(target) : JSON.stringify(discoveryTarget)}:${agent ?? ''}`
  }
}
