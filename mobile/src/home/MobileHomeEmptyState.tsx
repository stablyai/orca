import { Clipboard, Laptop, ScanQrCode } from 'lucide-react-native'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { usePhoneAccountOn } from '../account/phone-account'
import { isOneHeldBack, needsUpdate } from '../account/computers/account-computers'
import { phoneComputers } from '../account/computers/phone-computers'
import { usePhoneComputersState } from '../account/computers/use-account-computers'
import { AccountUnreachable } from '../account/screens/AccountUnreachable'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { AccountNoComputer } from '../account/screens/AccountNoComputer'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../components/sheets/SheetSecondaryButton'
import { TextInputModal } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { MobileHomeAppMoveBanner } from './MobileHomeAppMoveBanner'
import { MobileHomeTabEmpty } from './tabs/MobileHomeTabEmpty'

/** Feed with nothing paired: what to open on the computer, then Scan code or Paste code above the tabs. */
export function MobileHomeEmptyState(props: {
  contentMaxWidth: number
  isWideLayout: boolean
  /** The saved computers were read, so there really are none. */
  hostsRead: boolean
  onScanCode: () => void
  onPasteCode: (code: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [pasting, setPasting] = useState(false)
  const account = usePhoneAccountOn()?.account
  const computers = usePhoneComputersState()
  const { list, problem } = computers
  const wide = props.isWideLayout && {
    maxWidth: props.contentMaxWidth,
    width: '100%' as const,
    alignSelf: 'center' as const
  }
  if (account && props.hostsRead) {
    if (!list && !problem) {
      return <MobileStateView loading title={t('common.loading', 'Loading…')} />
    }
    if (problem === 'unreachable' && (!list?.complete || isOneHeldBack([], computers))) {
      return <AccountUnreachable onRetry={() => void phoneComputers.refresh()} />
    }
    return (
      <AccountNoComputer
        email={account.email}
        unreachable={problem === 'unreachable'}
        updateNeeded={needsUpdate([], computers)}
        onScanCode={props.onScanCode}
      />
    )
  }
  return (
    <>
      {/* Scrolls because a phone in landscape is shorter than the message and the buttons together. */}
      <ScrollView contentContainerStyle={[styles.content, wide]}>
        <MobileHomeAppMoveBanner />
        <MobileHomeTabEmpty
          centred
          icon={Laptop}
          title={t('home.emptyState.connectComputer', 'Connect your computer')}
          message={t(
            'home.emptyState.openSettingsMobile',
            'Open Orca on your computer, then Settings → Mobile.'
          )}
        />
      </ScrollView>
      <View style={[styles.foot, wide]}>
        <SheetPrimaryButton
          icon={ScanQrCode}
          label={t('app.pairScan.scanCode', 'Scan code')}
          onPress={props.onScanCode}
        />
        <SheetSecondaryButton
          icon={Clipboard}
          label={t('app.pairScan.pasteCode', 'Paste code')}
          onPress={() => setPasting(true)}
        />
      </View>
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

const stylesSheet = themedStyleSheet(() => ({
  content: { flexGrow: 1, paddingHorizontal: spacing.lg },
  foot: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }
}))
