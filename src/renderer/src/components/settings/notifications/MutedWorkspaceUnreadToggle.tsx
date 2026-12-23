import { BellOff } from 'lucide-react'
import { NotificationSettingToggle } from './NotificationSettingToggle'
import { getMutedWorkspaceUnreadEntry } from './muted-workspace-unread-search'

export function MutedWorkspaceUnreadToggle({
  checked,
  onToggle
}: {
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  const entry = getMutedWorkspaceUnreadEntry()
  return (
    <NotificationSettingToggle
      icon={<BellOff className="size-4" />}
      label={entry.title}
      description={entry.description}
      checked={checked}
      onToggle={onToggle}
    />
  )
}
