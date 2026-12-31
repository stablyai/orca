import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { useComposerQuickAgent } from '@/components/new-workspace/composer/use-composer-quick-agent'
import { isWorktreeLaunchProfiles } from '#shared/agent-launch/catalog/worktree-launch-profiles'

export function useWorktreeLaunchProfile(
  enabled: boolean,
  {
    observation,
    quickAgent,
    launchSelection,
    handleQuickAgentChange,
    chipAgentIds
  }: ReturnType<typeof useComposerQuickAgent>,
  restoredName?: string
) {
  const saved = useAppStoreKeyWhen(
    enabled,
    'settings',
    (settings) => settings?.worktreeLaunchProfiles,
    undefined
  )
  const [picked, setPicked] = useState<{ name: string; hostKey?: string } | undefined>(() =>
    restoredName ? { name: restoredName } : undefined
  )
  const profiles = isWorktreeLaunchProfiles(saved) ? saved : []
  const available =
    observation.model.state === 'settled'
      ? profiles.filter(({ agent }) => {
          const selection = observation.selectionFor(agent, 'chat')
          return (
            chipAgentIds?.has(agent) &&
            selection.ready &&
            selection.choice?.route === 'structured-native-chat'
          )
        })
      : []
  const active =
    launchSelection.choice?.route === 'structured-native-chat' &&
    (picked?.hostKey === undefined || picked.hostKey === observation.hostKey)
      ? available.find(({ name, agent }) => name === picked?.name && agent === quickAgent)
      : undefined
  const choices: AgentPickerChoice[] = available.map((profile, index) => ({
    id: `worktree-launch-profile:${profile.name}`,
    label: profile.name,
    icon: <MessageSquare className="size-4" />,
    leading: index < 3,
    searchOnly: index >= 3,
    checked: profile === active,
    onSelect: () => {
      handleQuickAgentChange(profile.agent, 'chat')
      setPicked({ name: profile.name, hostKey: observation.hostKey })
    }
  }))
  const chooseAgent: typeof handleQuickAgentChange = (...args) => {
    setPicked(undefined)
    handleQuickAgentChange(...args)
  }
  return { active, choices, chooseAgent }
}
