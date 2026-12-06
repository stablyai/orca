import { Button } from '../ui/components/Button'

/** A row's quiet text action: Paper's small button, tertiary for the one action a line offers (Retry, Undo). */
export function MobileBotTextButton(props: {
  label: string
  onPress: () => void
  disabled?: boolean
  accessibilityLabel?: string
  accent?: boolean
}) {
  return (
    <Button
      label={props.label}
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      variant={props.accent ? 'tertiary' : 'secondary'}
      size="sm"
    />
  )
}
