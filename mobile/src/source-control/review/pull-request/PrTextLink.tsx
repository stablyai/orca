import type { UiIcon } from '../../../ui/icon'
import { Button } from '../../../ui/components/Button'

// A text action under a comment, e.g. Reply, Resolve or Ask Claude to fix: Paper's sm button,
// soft by default and ghost (brand) for the accent action.
export function PrTextLink({
  label,
  onPress,
  busy = false,
  disabled = false,
  accent = false,
  icon
}: {
  label: string
  onPress: () => void
  busy?: boolean
  disabled?: boolean
  accent?: boolean
  icon?: UiIcon
}) {
  return (
    <Button
      label={label}
      onPress={onPress}
      loading={busy}
      disabled={disabled}
      icon={icon}
      variant={accent ? 'tertiary' : 'secondary'}
      size="sm"
    />
  )
}
