import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { HostKindIcon } from '../../components/icons/HostKindIcon'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'

/** The computer a row runs on, as the desktop's workspace pill: its icon, name, and its word while down. */
export function HostContextPill({
  hostId,
  label,
  healthLabel
}: {
  hostId: ExecutionHostId | undefined
  label: string | undefined
  healthLabel: string | undefined
}) {
  return (
    <View
      className="h-5 shrink flex-row items-center gap-1 rounded-sm bg-fill px-1.5"
      accessibilityLabel={[label, healthLabel].filter(Boolean).join(', ')}
    >
      <HostKindIcon hostId={hostId} size={16} />
      {label ? (
        // Why the cap is on the name, not the pill: a health word after a long name must stay readable.
        <Text
          variant="caption"
          weight="medium"
          tone="muted"
          numberOfLines={1}
          className="max-w-[100px] shrink"
        >
          {label}
        </Text>
      ) : null}
      {/* Why separate Text: the name truncates first so the health word stays readable. */}
      {healthLabel ? (
        <Text variant="caption" weight="medium" tone="muted" className="shrink-0">
          {label ? `· ${healthLabel}` : healthLabel}
        </Text>
      ) : null}
    </View>
  )
}
