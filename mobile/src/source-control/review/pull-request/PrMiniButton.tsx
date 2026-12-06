import type { LucideIcon } from 'lucide-react-native'
import { Button } from '../../../ui/components/Button'

// A small capsule action: Paper's sm button, primary when bright.
export function PrMiniButton({
  icon,
  label,
  onPress,
  busy = false,
  disabled = false,
  bright = false
}: {
  icon?: LucideIcon
  label: string
  onPress: () => void
  busy?: boolean
  disabled?: boolean
  bright?: boolean
}) {
  return (
    <Button
      label={label}
      onPress={onPress}
      loading={busy}
      disabled={disabled}
      icon={icon}
      variant={bright ? 'primary' : 'secondary'}
      size="sm"
    />
  )
}
