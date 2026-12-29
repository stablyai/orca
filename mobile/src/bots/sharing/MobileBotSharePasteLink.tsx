// From a link's first page: the link field, with Paste reading the clipboard on a tap (iOS asks on
// every read, so it never reads on its own). Continue waits until the text reads as a bot link.
import { useRef, useState } from 'react'
import { Text } from 'react-native'
import { parseBotShareId } from '../../../../src/shared/skills/sharing/skill-share-link'
import { TextField } from '../../components/composer-input/TextField'
import { MobileBotFormHeader } from '../core/MobileBotFormHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardReader } from '../../platform/clipboard/clipboard'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../core/MobileBotTextButton'

export function MobileBotSharePasteLink(props: {
  /** The chosen computer answers; until it does, Continue waits. */
  reachable: boolean
  value: string
  setValue: (value: string) => void
  error: string | null
  onBack: () => void
  onLink: (shareId: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const clipboard = useClipboardReader()
  const [feedback, setFeedback] = useState<'link' | 'clipboard' | null>(null)
  const pasteRead = useRef(0)
  const { value, setValue } = props
  const parsed = parseBotShareId(value)
  const shareId = props.reachable ? parsed : null
  const error =
    props.error ??
    (feedback === 'clipboard'
      ? t('session.useTerminalPaste.clipboardReadFailed', "Couldn't read the clipboard")
      : feedback === 'link' && !parsed
        ? t('bots.share.receive.invalidLink', 'Paste a valid bot link.')
        : null)
  const paste = async () => {
    const read = ++pasteRead.current
    try {
      const text = await clipboard.readText()
      if (read === pasteRead.current) {
        setValue(text.trim())
        setFeedback('link')
      }
    } catch {
      if (read === pasteRead.current) {
        setFeedback('clipboard')
      }
    }
  }
  return (
    <>
      <MobileBotFormHeader
        title={t('bots.share.receive.fromLink', 'From a link')}
        onBack={{ label: t('bots.new.title', 'New bot'), onPress: props.onBack }}
        trailing={{
          label: t('bots.share.receive.continue', 'Continue'),
          disabled: !shareId,
          onPress: () => shareId && props.onLink(shareId)
        }}
      />
      <Text style={styles.description}>
        {t('bots.share.receive.pasteDescription', 'Paste a link someone shared.')}
      </Text>
      <TextField
        value={value}
        onChangeText={(text) => {
          pasteRead.current++
          setFeedback(null)
          setValue(text)
        }}
        placeholder={t('bots.share.receive.link', 'Link')}
        accessibilityLabel={t('bots.share.receive.link', 'Link')}
        monospace
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        onBlur={() => {
          if (value.trim()) {
            setFeedback('link')
          }
        }}
        onSubmitEditing={() => (shareId ? props.onLink(shareId) : setFeedback('link'))}
        trailing={
          value ? undefined : (
            <MobileBotTextButton
              label={
                feedback === 'clipboard'
                  ? t('common.retry', 'Retry')
                  : t('bots.share.receive.paste', 'Paste')
              }
              onPress={() => void paste()}
            />
          )
        }
      />
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  description: { fontSize: 14, color: colors.textSecondary, marginBottom: spacing.sm },
  error: { fontSize: 13, color: colors.answerCardDestructiveText, marginTop: spacing.sm }
}))
