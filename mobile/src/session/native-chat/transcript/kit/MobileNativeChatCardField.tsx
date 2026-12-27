// A line to paste into on a card, with its button inside it: Paste while it is empty, then what to do.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { TextField } from '../../../../components/composer-input/TextField'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClipboardReader } from '../../../../platform/clipboard/clipboard'
import { concentricRadius, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import type { MobileNativeChatCardAction } from './MobileNativeChatCardButton'
import { CHAT_CARD_BUTTON } from './mobile-native-chat-card-layout'
import { useMobileNativeChatCardPress } from './use-mobile-native-chat-card-press'

const INSET = spacing.xsm

/** `filled`: there is something to send; `raised`: a way to fill the line. */
function FieldButton({
  action,
  look,
  fontScale
}: {
  action: MobileNativeChatCardAction
  look: 'filled' | 'raised' | 'idle'
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const pressLook = useMobileNativeChatCardPress()
  const ink =
    look === 'filled'
      ? colors.composerSurface
      : look === 'raised'
        ? colors.textPrimary
        : colors.textMuted
  return (
    <MobilePendingButton
      label={action.label}
      pending={action.pending}
      disabled={action.disabled}
      disabledStyle={styles.idle}
      onPress={action.onPress}
      accessibilityLabel={action.accessibilityLabel}
      hitSlop={INSET}
      pressLook={pressLook}
      style={[styles.button, look !== 'idle' && styles[look]]}
      labelStyle={[styles.label, { color: ink }, scaledType(14, fontScale, 5)]}
      spinnerColor={ink}
    />
  )
}

export function MobileNativeChatCardField({
  label,
  placeholder,
  value,
  onChangeText,
  secret = false,
  action,
  fontScale
}: {
  label: string
  placeholder: string
  value: string
  onChangeText: (value: string) => void
  secret?: boolean
  action: MobileNativeChatCardAction
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const ready = value.trim() !== '' && !action.disabled
  const t = useMobileTranslation()
  const clipboard = useClipboardReader()
  const [pastes, setPastes] = useState(false)
  useEffect(() => {
    let latest = 0
    const look = (): void => {
      const asked = ++latest
      void clipboard.contents().then(
        ({ text }) => asked === latest && setPastes(text),
        () => {}
      )
    }
    look()
    // Back from the page the words were copied on.
    const foreground = AppState.addEventListener('change', (state) => state === 'active' && look())
    return () => {
      latest += 1
      foreground.remove()
    }
  }, [clipboard])
  const edits = useRef(0)
  useLayoutEffect(() => {
    edits.current += 1
    // A field that closed takes no late words either.
    return () => {
      edits.current += 1
    }
  }, [value])
  // A refused read leaves the line to be typed in, and words typed meanwhile stay.
  const paste = (): void => {
    const before = edits.current
    void clipboard.readText().then(
      (text) => {
        if (!text.trim()) {
          setPastes(false)
        } else if (edits.current === before) {
          onChangeText(text.trim())
        }
      },
      () => setPastes(false)
    )
  }
  const offersPaste = pastes && value === '' && !action.pending
  return (
    <TextField
      accessibilityLabel={label}
      placeholder={placeholder}
      value={value}
      onChangeText={onChangeText}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      editable={!action.pending}
      onSubmitEditing={ready && !action.pending ? action.onPress : undefined}
      trailing={
        <FieldButton
          action={
            offersPaste
              ? { label: t('chat.card.paste', 'Paste'), onPress: paste }
              : { ...action, disabled: !ready }
          }
          look={offersPaste ? 'raised' : ready || action.pending ? 'filled' : 'idle'}
          fontScale={fontScale}
        />
      }
      style={[styles.field, styles.input]}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: CHAT_CARD_BUTTON,
    marginTop: spacing.md + spacing.xxs,
    paddingLeft: spacing.md + spacing.xxs,
    paddingRight: INSET,
    borderWidth: 0,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  input: { paddingVertical: INSET },
  button: {
    minHeight: CHAT_CARD_BUTTON - INSET * 2,
    paddingHorizontal: spacing.md,
    borderRadius: concentricRadius(radii.control, INSET),
    alignItems: 'center',
    justifyContent: 'center'
  },
  filled: { backgroundColor: colors.textPrimary },
  raised: { backgroundColor: colors.composerSurface },
  idle: { opacity: 1 },
  label: { fontWeight: '600' }
}))
