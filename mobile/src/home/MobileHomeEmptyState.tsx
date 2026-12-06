import { Laptop } from 'lucide-react-native'
import { useState } from 'react'
import { TextInputModal } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { EmptyState } from '../ui/components/EmptyState'
import { ScrollView } from '../ui/primitives'
import { MobileHomeAppMoveBanner } from './MobileHomeAppMoveBanner'

/** Feed with nothing paired: what to open on the computer, then Scan code, or Paste code under it. */
export function MobileHomeEmptyState(props: {
  contentMaxWidth: number
  isWideLayout: boolean
  onScanCode: () => void
  onPasteCode: (code: string) => void
}) {
  const t = useMobileTranslation()
  const [pasting, setPasting] = useState(false)
  return (
    <>
      {/* Scrolls because a phone in landscape is shorter than the message and the buttons together. */}
      <ScrollView
        contentContainerClassName="grow pb-12"
        contentContainerStyle={
          props.isWideLayout
            ? { maxWidth: props.contentMaxWidth, width: '100%', alignSelf: 'center' }
            : undefined
        }
      >
        <MobileHomeAppMoveBanner />
        <EmptyState
          icon={Laptop}
          title={t('home.emptyState.connectComputer', 'Connect your computer')}
          body={t(
            'home.emptyState.openSettingsMobile',
            'Open Orca on your computer, then Settings → Mobile.'
          )}
          action={{ label: t('app.pairScan.scanCode', 'Scan code'), onPress: props.onScanCode }}
          link={{
            label: t('app.pairScan.pasteCode', 'Paste code'),
            onPress: () => setPasting(true)
          }}
        />
      </ScrollView>
      <TextInputModal
        visible={pasting}
        title={t('app.pairScan.pasteCodeTitle', 'Paste pairing code')}
        message={t(
          'app.pairScan.pasteCodeMessage',
          'Copy the code shown under the QR on your computer.'
        )}
        placeholder={t(
          'app.pairScan.pasteCodePlaceholder',
          'orca://pair?code=... or paste the code'
        )}
        onSubmit={(code) => {
          setPasting(false)
          props.onPasteCode(code)
        }}
        onCancel={() => setPasting(false)}
      />
    </>
  )
}
