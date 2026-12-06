import { StyleSheet } from 'react-native'
import { AlertCircle } from 'lucide-react-native'
import { Spinner } from '../../../ui/components/Progress'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { nativeChatCompactionLabel } from './notices/native-chat-notice-copy'
import type { NativeChatNoticeLook } from '../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

/** The divider's row: its rules either side of the label. */
export const DIVIDER_CLASS = 'flex-row items-center gap-3 py-2'
/** One hairline rule; give it `HAIRLINE_RULE` for its height. */
export const DIVIDER_RULE_CLASS = 'flex-1 bg-separator'
export const HAIRLINE_RULE = { height: StyleSheet.hairlineWidth } as const

/** A quiet line across the transcript with a label in the middle; a compaction's runs or fails. */
export function MobileNativeChatDivider({
  label,
  state
}: {
  label: string
  state?: 'running' | 'failed'
}): React.JSX.Element {
  const colors = useUiColors()
  const failed = state === 'failed'
  const rule = failed ? 'flex-1 bg-danger' : DIVIDER_RULE_CLASS
  return (
    <View
      className={DIVIDER_CLASS}
      accessibilityRole="text"
      accessibilityLabel={label}
      accessibilityLiveRegion={state === 'running' ? 'polite' : undefined}
    >
      <View className={rule} style={HAIRLINE_RULE} />
      {state === 'running' ? <Spinner /> : null}
      {failed ? <Icon icon={AlertCircle} size={16} color={colors.dangerText} /> : null}
      <Text
        variant="caption"
        tone={failed ? 'danger' : 'muted'}
        className={failed ? 'shrink text-center' : undefined}
      >
        {label}
      </Text>
      <View className={rule} style={HAIRLINE_RULE} />
    </View>
  )
}

/** A finished compaction with the sizes its provider reported, or the one that failed and why. */
export function MobileNativeChatCompactionDivider({
  look,
  failureText
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  failureText: string
}): React.JSX.Element {
  const t = useMobileTranslation()
  return look.failure ? (
    <MobileNativeChatDivider label={failureText} state="failed" />
  ) : (
    <MobileNativeChatDivider label={nativeChatCompactionLabel(look, t)} />
  )
}
