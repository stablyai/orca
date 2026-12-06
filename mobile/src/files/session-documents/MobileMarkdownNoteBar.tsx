import { StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { cn, View } from '../../ui/primitives'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'

export type MobileMarkdownNoteBarAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  pending?: boolean
}

export type MobileMarkdownNoteBarProps = {
  /** One line about the note, e.g. a save error or "Changed on desktop". */
  reason?: { text: string; tone?: 'danger' | 'warning' }
  /** The quiet way out at the leading edge, e.g. Discard. */
  quiet?: MobileMarkdownNoteBarAction
  /** The next step at the trailing edge, e.g. Save; secondary for a step that changes nothing. */
  primary?: MobileMarkdownNoteBarAction & { secondary?: boolean }
}

/** The note's next step at its foot, shown while the keyboard is down, as a detail page's bottom toolbar. */
export function MobileMarkdownNoteBar({ reason, quiet, primary }: MobileMarkdownNoteBarProps) {
  const insets = useSafeAreaInsets()
  // With no quiet action, the reason takes the leading slot beside the button.
  const inlineReason = reason && !quiet && primary ? reason : null
  return (
    <View className="bg-background" style={{ paddingBottom: insets.bottom }}>
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      {reason && !inlineReason ? (
        <Text
          variant="footnote"
          tone={reason.tone ?? 'muted'}
          numberOfLines={3}
          className={cn('px-4 pt-2 text-center', !quiet && !primary && 'pb-2')}
        >
          {reason.text}
        </Text>
      ) : null}
      {quiet || primary ? (
        <View className="flex-row items-center gap-2 px-4 pt-2">
          {inlineReason ? (
            <Text
              variant="footnote"
              tone={inlineReason.tone ?? 'muted'}
              numberOfLines={2}
              className="min-w-0 flex-1"
            >
              {inlineReason.text}
            </Text>
          ) : null}
          {quiet ? (
            <Button
              label={quiet.label}
              variant="secondary"
              disabled={quiet.disabled}
              onPress={quiet.onPress}
            />
          ) : null}
          {inlineReason ? null : <View className="flex-1" />}
          {primary ? (
            <Button
              label={primary.label}
              variant={primary.secondary ? 'secondary' : 'primary'}
              loading={primary.pending}
              disabled={primary.disabled}
              onPress={primary.onPress}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
