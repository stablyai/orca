// One time over what arrived while you were away, so no line needs its own.
import { createContext, useContext } from 'react'
import { Text } from 'react-native'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { chatMetaType } from './mobile-native-chat-message-styles'
import { useMobileMessageTime } from './use-mobile-message-time'

export type MobileNativeChatStamp = {
  from: number
  to: number
  /** No turn's break sits above it, so it brings its own space. */
  spaced?: true
}

/** The stamp over the row that opens a run of updates; null on every other row. */
export const MobileNativeChatStampContext = createContext<MobileNativeChatStamp | null>(null)

export function MobileNativeChatTimeStamp({
  fontScale
}: {
  fontScale: number
}): React.JSX.Element | null {
  const stamp = useContext(MobileNativeChatStampContext)
  return stamp ? <Stamp stamp={stamp} fontScale={fontScale} /> : null
}

function Stamp({
  stamp: { from, to, spaced },
  fontScale
}: {
  stamp: MobileNativeChatStamp
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileMessageTime()
  return (
    <Text
      accessibilityLabel={[time.full(from), to > from ? time.full(to) : null]
        .filter(Boolean)
        .join(', ')}
      style={[styles.stamp, spaced && styles.spaced, chatMetaType(fontScale)]}
    >
      {time.range(from, to)}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  spaced: { paddingTop: spacing.lg },
  stamp: {
    paddingBottom: spacing.xs,
    textAlign: 'center',
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
