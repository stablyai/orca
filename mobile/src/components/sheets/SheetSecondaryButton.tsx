import type { LucideIcon } from 'lucide-react-native'
import { Button } from '../../ui/components/Button'

/** The quiet choice under a SheetPrimaryButton, e.g. "Paste code" under "Scan code", or Cancel: Paper's secondary Button, lg. */
export function SheetSecondaryButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  icon,
  accessibilityLabel
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  icon?: LucideIcon
  accessibilityLabel?: string
}) {
  return (
    <Button
      label={label}
      onPress={onPress}
      variant="secondary"
      size="lg"
      icon={icon}
      disabled={disabled}
      loading={busy}
      accessibilityLabel={accessibilityLabel}
    />
  )
}
