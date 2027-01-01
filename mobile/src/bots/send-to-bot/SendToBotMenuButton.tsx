import { useRef, useState } from 'react'
import { Pressable, StyleSheet, View, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'

/** "Send to bot…" as a menu's row. */
export function useSendToBotAction(onSend: () => void): ActionSheetAction {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return {
    label: t('bots.sendTask.menu', 'Send to bot…'),
    renderIcon: () => <MobileBotFaceIcon size={17} color={colors.textPrimary} />,
    closeBeforePress: true,
    onPress: onSend
  }
}

type MenuProps = { attachedTo: 'button' | 'row'; onSend: () => void }
export function SendToBotMenuButton({ attachedTo, onSend }: MenuProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const anchor = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const onButton = attachedTo === 'button'
  const color = onButton ? colors.onAccent : colors.textPrimary
  const close = () => setOpen(false)
  const action = useSendToBotAction(onSend)
  return (
    <>
      <Pressable
        ref={anchor}
        accessibilityRole="button"
        accessibilityLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [
          styles.center,
          onButton ? styles.button : styles.row,
          pressed && (onButton ? styles.buttonPressed : styles.rowOpen),
          open && !onButton && styles.rowOpen
        ]}
      >
        {onButton && open ? <View style={styles.buttonOpen} /> : null}
        {onButton || !open ? (
          <View style={[styles.divider, onButton ? styles.buttonDivider : styles.rowDivider]} />
        ) : null}
        <ChevronDown size={17} strokeWidth={2.2} color={color} />
      </Pressable>
      <PullDownMenu visible={open} anchorRef={anchor} onClose={close} groups={[[action]]} />
    </>
  )
}
const stylesSheet = themedStyleSheet((colors) => ({
  center: { alignItems: 'center', justifyContent: 'center' },
  button: {
    width: 48,
    alignSelf: 'stretch',
    overflow: 'hidden',
    borderTopRightRadius: radii.button,
    borderBottomRightRadius: radii.button,
    backgroundColor: colors.accentBlue
  },
  buttonPressed: { opacity: feedback.pressedOpacity },
  buttonOpen: { ...StyleSheet.absoluteFill, backgroundColor: colors.onAccent, opacity: 0.2 },
  divider: { position: 'absolute', left: 0, width: 1 },
  buttonDivider: { top: 0, bottom: 0, backgroundColor: colors.onAccent, opacity: 0.35 },
  row: { width: 52 },
  rowOpen: { backgroundColor: colors.translucentFill },
  rowDivider: { top: 10, bottom: 10, backgroundColor: colors.separator }
}))
