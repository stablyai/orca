import { Button } from '../../../ui/components/Button'

/** A `/mcp` tray button: primary, secondary or plain, as Paper's primary, soft and ghost buttons. */
export function McpButton({
  label,
  tone,
  tall = false,
  busy = false,
  disabled = false,
  onPress
}: {
  label: string
  tone: 'primary' | 'secondary' | 'plain'
  tall?: boolean
  busy?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  return (
    <Button
      label={label}
      variant={tone === 'primary' ? 'primary' : tone === 'secondary' ? 'secondary' : 'tertiary'}
      size={tall ? 'md' : 'sm'}
      loading={busy}
      disabled={disabled}
      onPress={onPress}
    />
  )
}
