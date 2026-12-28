// A tool row's details: its sign-in line, the sign-in or retry, the paste-back from the browser and Remove.
import { Text } from 'react-native'
import { Copy, ExternalLink, Trash2 } from 'lucide-react-native'
import type { BotToolPhoneSignIn } from '../../../../bots/tools/use-bot-tool-phone-sign-in'
import { TextField } from '../../../../components/composer-input/TextField'
import { composerInputStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatSheetButton } from '../kit/MobileNativeChatDetailsSheet'

export function MobileBotToolAddedSheetBody({
  line,
  signIn,
  action,
  address,
  onAddress,
  onRemove,
  removeLabel,
  busy,
  error,
  fontScale
}: {
  /** Its sign-in line, such as "Signed in" or "Needs sign-in". */
  line: string | null
  signIn: BotToolPhoneSignIn
  /** The sign-in or retry the tool's face calls for. */
  action: string | null
  address: string
  onAddress: (address: string) => void
  onRemove: () => void
  removeLabel: string
  busy: boolean
  error: string | null
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const meta = scaledType(typography.metaSize, fontScale, 4)
  const body = scaledType(typography.bodySize, fontScale)
  const { attempt } = signIn
  const pasted = address.trim()
  const finish = () => {
    if (pasted) {
      signIn.finish(pasted)
    }
  }
  const errorLine = error ? <Text style={[styles.error, meta]}>{error}</Text> : null
  if (attempt) {
    return (
      <>
        <Text style={[styles.hint, body]}>
          {signIn.opensHere
            ? t(
                'bots.tools.signIn.pasteLanded',
                'After you sign in, paste the address you landed on.'
              )
            : t(
                'bots.tools.signIn.copyThenPaste',
                'Copy the link, sign in from your browser, then paste the address you landed on.'
              )}
        </Text>
        <TextField
          value={address}
          onChangeText={onAddress}
          monospace
          placeholder={t('bots.tools.signIn.pastePlaceholder', 'Paste the address')}
          accessibilityLabel={t('bots.tools.address', 'Address')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="done"
          editable={!attempt.finishing}
          onSubmitEditing={finish}
          style={composerInputStyles.filledField}
        />
        {errorLine}
        <SheetPrimaryButton
          label={t('bots.tools.signIn.finish', 'Finish')}
          disabled={!pasted}
          busy={attempt.finishing}
          onPress={finish}
        />
        {attempt.url && !signIn.opensHere ? (
          // This phone's shell can't open a link this long; the browser finishes the same attempt.
          <MobileNativeChatSheetButton
            label={
              signIn.copied
                ? t('common.copied', 'Copied')
                : t('bots.tools.signIn.copyLink', 'Copy link')
            }
            icon={Copy}
            onPress={signIn.copyLink}
          />
        ) : attempt.url ? (
          <MobileNativeChatSheetButton
            label={t('bots.tools.signIn.openAgain', 'Open page again')}
            icon={ExternalLink}
            onPress={signIn.openAgain}
          />
        ) : null}
        <SheetSecondaryButton label={t('common.cancel', 'Cancel')} onPress={signIn.cancel} />
      </>
    )
  }
  return (
    <>
      {line ? <Text style={[styles.hint, body]}>{line}</Text> : null}
      {errorLine}
      {action ? (
        <SheetPrimaryButton
          label={action}
          busy={signIn.starting}
          disabled={busy}
          onPress={signIn.start}
        />
      ) : null}
      <MobileNativeChatSheetButton
        label={removeLabel}
        icon={Trash2}
        destructive
        pending={busy}
        disabled={signIn.starting}
        onPress={onRemove}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  hint: { color: colors.textSecondary },
  error: { color: colors.statusRed }
}))
