import { View } from 'react-native'
import { SheetSecondaryButton } from '../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { PairingProgress } from './pairing-visuals'

/** Pairing with a code that did not come through the camera: the progress alone, with a way out. */
export function PairingConnectingView({
  paired,
  onCancel,
  bottomInset
}: {
  paired: boolean
  onCancel: () => void
  bottomInset: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.fill}>
      <View style={styles.centered}>
        <PairingProgress succeeded={paired} />
      </View>
      <View
        style={[
          styles.foot,
          { paddingBottom: Math.max(bottomInset, spacing.lg) },
          paired && styles.gone
        ]}
      >
        <SheetSecondaryButton
          label={t('common.cancel', 'Cancel')}
          disabled={paired}
          onPress={onCancel}
        />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  fill: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  foot: { paddingHorizontal: spacing.lg },
  gone: { opacity: 0 }
}))
