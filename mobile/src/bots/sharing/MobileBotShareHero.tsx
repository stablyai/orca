// The bot at the top of Share and of a shared link's review: its face, name and purpose, as an
// empty state sets its title and line.
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotAvatar } from '../avatars/MobileBotAvatar'

export function MobileBotShareHero(props: {
  avatar: MobileBotAvatarSource
  faceSize: number
  name: string
  purpose: string | null
  purposeLines: number
  /** A line under the purpose, e.g. who shared it and when. */
  children?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.hero}>
      <MobileBotAvatar avatar={props.avatar} size={props.faceSize} />
      <Text style={styles.name} numberOfLines={2}>
        {props.name}
      </Text>
      {props.purpose ? (
        <Text style={styles.purpose} numberOfLines={props.purposeLines}>
          {props.purpose}
        </Text>
      ) : null}
      {props.children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  hero: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm
  },
  name: {
    ...type.emptyTitle,
    color: colors.textPrimary,
    marginTop: spacing.sm,
    textAlign: 'center'
  },
  purpose: { ...type.emptyBody, color: colors.textSecondary, textAlign: 'center' }
}))
