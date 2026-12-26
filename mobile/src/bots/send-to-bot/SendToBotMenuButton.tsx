import { useRef, useState } from 'react'
import { Pressable, StyleSheet, View, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The ⌄ attached to a task's start control, with Send to bot… in its menu. */
export function SendToBotMenuButton({
  attachedTo,
  onSend
}: {
  attachedTo: 'button' | 'row'
  onSend: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const anchor = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const onButton = attachedTo === 'button'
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
          onButton ? styles.button : styles.row,
          pressed && (onButton ? styles.buttonPressed : styles.rowOpen),
          open && !onButton && styles.rowOpen
        ]}
      >
        {onButton && open ? <View style={styles.buttonOpen} /> : null}
        {onButton || !open ? (
          <View style={onButton ? styles.buttonDivider : styles.rowDivider} />
        ) : null}
        <ChevronDown
          size={17}
          strokeWidth={2.2}
          color={onButton ? colors.bgBase : colors.textPrimary}
        />
      </Pressable>
      <PullDownMenu
        visible={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              label: t('bots.sendTask.menu', 'Send to bot…'),
              renderIcon: () => <MobileBotFaceIcon size={17} color={colors.textPrimary} />,
              // Opens a sheet, so the menu's own modal must be gone first.
              closeBeforePress: true,
              onPress: onSend
            }
          ]
        ]}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderTopRightRadius: radii.control,
    borderBottomRightRadius: radii.control,
    backgroundColor: colors.textPrimary
  },
  buttonPressed: { opacity: feedback.pressedOpacity },
  buttonOpen: { ...StyleSheet.absoluteFill, backgroundColor: colors.bgBase, opacity: 0.2 },
  buttonDivider: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: colors.bgBase,
    opacity: 0.35
  },
  row: { width: 52, alignItems: 'center', justifyContent: 'center' },
  rowOpen: { backgroundColor: colors.translucentFill },
  rowDivider: {
    position: 'absolute',
    left: 0,
    top: 10,
    bottom: 10,
    width: 1,
    backgroundColor: colors.separator
  }
}))
