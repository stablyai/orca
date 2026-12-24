import { useContext, type ReactNode } from 'react'
import { View } from 'react-native'
import { radii } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { MobileBotGroupRowPlacesContext } from './use-mobile-bot-group-post-landing'

/** One transcript row, which a link can scroll to; it is tinted while it is the one landed on. */
export function MobileBotGroupRowPlace({
  rowId,
  children
}: {
  rowId: string
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const places = useContext(MobileBotGroupRowPlacesContext)
  return (
    <View
      style={places?.landedId === rowId ? styles.landed : undefined}
      onLayout={(event) => places?.note(rowId, event.nativeEvent.layout.y)}
    >
      {children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  landed: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.surface,
    outlineWidth: 1,
    outlineColor: colors.borderSubtle,
    outlineStyle: 'solid'
  }
}))
