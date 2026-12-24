import { Text } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  MobileNativeChatDetailsSheet,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'

/** A card this phone can't draw: what it is, and where to finish it. The host's own line, which has
 *  the details, opens on tap. */
export function MobileBotCardFallback({
  icon,
  title,
  meta,
  fallback,
  fontScale
}: {
  icon: LucideIcon
  title: string
  meta: string
  fallback?: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const sheet = useMobileNativeChatDetailsSheet()
  return (
    <>
      <MobileNativeChatStatusCard
        icon={icon}
        tone="neutral"
        title={title}
        meta={meta}
        onPress={fallback ? sheet.show : undefined}
        fontScale={fontScale}
      />
      {fallback ? (
        <MobileNativeChatDetailsSheet sheet={sheet} title={title}>
          <Text selectable style={styles.fallback}>
            {fallback}
          </Text>
        </MobileNativeChatDetailsSheet>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fallback: { ...type.body, color: colors.chatForegroundStrong }
}))
