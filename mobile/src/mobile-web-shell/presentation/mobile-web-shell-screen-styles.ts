import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileWebShellScreenStylesSheet = themedStyleSheet((colors) => ({
  shellRoot: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  shellView: { flex: 1 },
  unpaintedOverlay: { opacity: 0 }
}))
