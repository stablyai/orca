import { CircleAlert } from 'lucide-react-native'
import { ScrollView, StyleSheet } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { PairingFailure } from './pairing-failure'

const styles = StyleSheet.create({ fill: { flex: 1 }, scrollFill: { flexGrow: 1 } })

/** A failed pairing: Try again while the code can still work, else the ways to a new one. */
export function PairingFailureView({
  failure,
  camera,
  onRetry,
  onScan,
  onPaste,
  bottomInset
}: {
  failure: PairingFailure
  /** The code came from this phone's camera, so that is the other way offered beside Try again. */
  camera: boolean
  onRetry: () => void
  onScan: () => void
  onPaste: () => void
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const scan = { label: t('app.pairScan.scanCode', 'Scan code'), onPress: onScan }
  const paste = { label: t('app.pairScan.pasteCode', 'Paste code'), onPress: onPaste }
  return (
    <ArrivalFade animate style={styles.fill}>
      {/* Scrolls so an opened log never pushes the actions off screen. */}
      <ScrollView contentContainerStyle={styles.scrollFill}>
        <MobileStateView
          icon={CircleAlert}
          title={t('app.pairScan.couldNotPair', 'Couldn’t pair')}
          message={failure.message}
          details={failure.details}
          action={
            failure.canRetry
              ? { label: t('app.pairScan.retry', 'Try again'), onPress: onRetry }
              : scan
          }
          secondaryAction={failure.canRetry && camera ? scan : paste}
          bottomInset={bottomInset}
        />
      </ScrollView>
    </ArrivalFade>
  )
}
