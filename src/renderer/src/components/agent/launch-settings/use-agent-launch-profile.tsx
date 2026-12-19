import type { ReactNode } from 'react'
import {
  AGENT_PROFILE_OPTION_ID,
  agentProfileChangesModelCatalog,
  supportsAgentProfiles
} from '../../../../../shared/agent-launch/profiles/agent-profiles'
import { codexProfileChatOffered } from '@/lib/agent-session/launch/codex-profile-chat-support'
import type { AgentDedicatedChoices } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { AgentPickerEdit } from '../../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { useEffect } from 'react'
import { syncAgentPickerCatalogProfile } from '../agent-launch-picker-acquisition'
import { AgentLaunchProfileRow } from './AgentLaunchProfileRow'
import { useAgentProfiles } from './use-agent-profiles'

export type AgentLaunchProfileControl = {
  profileRow: ReactNode
  launchEntry: AgentPickerEntry
}

export function useAgentLaunchProfile({
  entry,
  state,
  disabled,
  browsing,
  switcher,
  installed,
  searching,
  optionWriteInFlight,
  onEdit
}: {
  entry: AgentPickerEntry
  state: {
    effectiveChoices: AgentDedicatedChoices
    argumentsView: { choices: AgentDedicatedChoices }
  }
  disabled?: boolean
  browsing: boolean
  switcher: boolean
  installed: boolean
  searching: boolean
  optionWriteInFlight?: boolean
  onEdit: (edit: AgentPickerEdit) => void
}): AgentLaunchProfileControl {
  const profileAgent = supportsAgentProfiles(entry.agent) ? entry.agent : undefined
  const enabled = Boolean(profileAgent && !switcher && !browsing)
  const profiles = useAgentProfiles(entry, enabled)
  const selectedProfile = profileAgent
    ? (state.argumentsView.choices.options?.[AGENT_PROFILE_OPTION_ID] ??
      state.effectiveChoices.options?.[AGENT_PROFILE_OPTION_ID])
    : undefined
  const chatTakesProfile =
    profileAgent !== 'codex' || codexProfileChatOffered(entry.draftTarget?.executionHostId)
  const changesModels = Boolean(profileAgent && agentProfileChangesModelCatalog(profileAgent))
  useEffect(() => {
    if (!enabled || !changesModels || !profileAgent || !entry.ownerKey) {
      return
    }
    syncAgentPickerCatalogProfile(entry.ownerKey, profileAgent, selectedProfile)
  }, [changesModels, enabled, entry.ownerKey, profileAgent, selectedProfile])
  const launchEntry: AgentPickerEntry =
    profileAgent && selectedProfile && !chatTakesProfile && entry.surfaces.includes('terminal')
      ? { ...entry, surfaces: ['terminal'], defaultSurface: 'terminal' }
      : entry
  const profileRow =
    profileAgent &&
    enabled &&
    installed &&
    !searching &&
    (profiles.length > 0 || selectedProfile) ? (
      <AgentLaunchProfileRow
        profiles={profiles}
        selected={selectedProfile}
        disabled={disabled || Boolean(optionWriteInFlight)}
        onSelect={(profile) =>
          onEdit({
            kind: 'choice',
            patch: { options: { [AGENT_PROFILE_OPTION_ID]: profile } }
          })
        }
      />
    ) : null
  return { profileRow, launchEntry }
}
