import { Pressable, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon } from '../icons/Icon'
import { Cancel01Icon } from '../icons/icon-set'
import { pressScaleDimStyle } from '../motion/press-motion'
import { controlHeight, hitTarget, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

// Paper's Cancel and confirm slots, and the picker bar's inset; no token has these.
const FORM_SLOT = 72
const PICKER_BAR_INSET = 10

// Form: Cancel leading, one-verb confirm trailing. Picker: ✕ leading, closes on pick, no confirm.
export type SheetBarVariant =
  | {
      variant: 'form'
      cancelLabel: string
      confirmLabel: string
      onConfirm: () => void
      /** Until the form is valid. */
      confirmDisabled?: boolean
    }
  | { variant: 'picker'; closeLabel: string }

type SheetBarProps = SheetBarVariant & { title: string; onDismiss: () => void }

export function SheetBar(props: SheetBarProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const title = (
    <Text weight="semibold" numberOfLines={1} role="heading" style={styles.title}>
      {props.title}
    </Text>
  )
  if (props.variant === 'picker') {
    return (
      <View style={[styles.bar, styles.pickerBar]}>
        <Pressable
          onPress={props.onDismiss}
          role="button"
          aria-label={props.closeLabel}
          style={styles.closeTarget}
        >
          {({ pressed }) => (
            <MotionView style={[styles.closeCircle, pressScaleDimStyle(pressed, reduceMotion)]}>
              <Icon icon={Cancel01Icon} size={20} tone="secondary" />
            </MotionView>
          )}
        </Pressable>
        {title}
        <View style={styles.closeTarget} />
      </View>
    )
  }
  const confirmDisabled = props.confirmDisabled === true
  return (
    <View style={[styles.bar, styles.formBar]}>
      <Pressable onPress={props.onDismiss} role="button" style={styles.textSlot}>
        {({ pressed }) => (
          <MotionView style={pressScaleDimStyle(pressed, reduceMotion)}>
            <Text numberOfLines={1}>{props.cancelLabel}</Text>
          </MotionView>
        )}
      </Pressable>
      {title}
      <Pressable
        onPress={props.onConfirm}
        disabled={confirmDisabled}
        role="button"
        aria-disabled={confirmDisabled}
        style={styles.textSlot}
      >
        {({ pressed }) => (
          <MotionView style={pressScaleDimStyle(pressed, reduceMotion)}>
            <Text
              weight="semibold"
              tone={confirmDisabled ? 'faintForeground' : 'brandText'}
              numberOfLines={1}
              style={styles.trailingLabel}
            >
              {props.confirmLabel}
            </Text>
          </MotionView>
        )}
      </Pressable>
    </View>
  )
}

const sheet = uiStyleSheet(({ colors }) => ({
  // minHeight so Dynamic Type can grow the bar.
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    minHeight: controlHeight.default
  },
  formBar: { paddingHorizontal: space[4] },
  pickerBar: { paddingHorizontal: PICKER_BAR_INSET },
  title: { flex: 1, textAlign: 'center' },
  // minWidth, not Paper's fixed 72, so a longer translation isn't cut off.
  textSlot: { minWidth: FORM_SLOT, minHeight: hitTarget, justifyContent: 'center' },
  trailingLabel: { textAlign: 'right' },
  closeTarget: {
    width: hitTarget,
    height: hitTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  closeCircle: {
    width: controlHeight.compact,
    height: controlHeight.compact,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fill
  }
}))
