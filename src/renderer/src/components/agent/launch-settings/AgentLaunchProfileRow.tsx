import { useTranslate } from '@/i18n/use-translate'
import { AgentChoiceMenu } from './AgentChoiceMenu'

// Not a valid profile name for any supported agent, so it cannot collide with one.
const DEFAULT_PROFILE = '-'

/** One launch's named config profile; choosing the default clears the profile flag. */
export function AgentLaunchProfileRow({
  profiles,
  selected,
  disabled,
  onSelect
}: {
  profiles: readonly string[]
  selected?: string
  disabled?: boolean
  onSelect: (profile: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!selected && profiles.length === 0) {
    return null
  }
  const names = selected && !profiles.includes(selected) ? [selected, ...profiles] : profiles
  return (
    <AgentChoiceMenu
      label={t('agentPicker.profile', 'Profile')}
      row
      disabled={disabled}
      value={selected ?? DEFAULT_PROFILE}
      choices={[
        { value: DEFAULT_PROFILE, label: t('agentPicker.profileDefault', 'Default') },
        ...names.map((name) => ({ value: name, label: name }))
      ]}
      onChange={(value) => onSelect(value === DEFAULT_PROFILE ? null : value)}
    />
  )
}
