import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { PairingProgress } from '../../pairing/pairing-visuals'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** A finished sign-in's check, on its way Home. */
export function AccountSignedIn() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <ArrivalFade animate style={styles.page}>
      <PairingProgress succeeded doneLabel={t('mcpServers.signedIn', 'Signed in')} />
    </ArrivalFade>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.groupedPage
  }
}))
