import { useId, useState, type ReactNode } from 'react'
import {
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent
} from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState, type MotionSpec } from '../../components/motion/page-motion'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { spring } from '../motion/motion-tokens'
import { rowHighlightStyle } from '../motion/press-motion'
import { controlHeight, radius, screenMargin, space } from '../theme/tokens'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import {
  DIALOG_EXIT,
  DialogModal,
  destructiveAware,
  useDialogPresence,
  type DialogAction
} from './Dialog'
import { Text } from './Text'

// Paper's custom sheet: slides up on spring.default, clamped at its resting edge.
const SHEET_ENTER: MotionSpec = { spring: { ...spring.default, overshootClamping: true } }

const sheet = uiStyleSheet(({ colors }) => ({
  boxNone: { pointerEvents: 'box-none' },
  bottom: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  actionSheet: { gap: space[2] },
  group: { overflow: 'hidden', borderRadius: radius.lg, backgroundColor: colors.popover },
  header: { paddingVertical: space[3], paddingHorizontal: space[4] },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator },
  row: {
    minHeight: controlHeight.prominent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[4],
    paddingVertical: space[3]
  },
  centeredText: { textAlign: 'center' }
}))

export type ActionSheetProps = {
  visible: boolean
  // One muted line above the choices.
  title?: string
  // Destructive first; at most three, Cancel makes four.
  actions: readonly DialogAction[]
  cancelLabel: string
  // Cancel, a tap on the scrim, Escape and Back. The caller hides the sheet from every handler.
  onCancel: () => void
  onExited?: () => void
}

/**
 * Action sheet for choices about an action the person started; Cancel sits apart at the bottom.
 * Open the next dialog or sheet from `onExited`, which runs once this one's Modal is gone.
 */
export function ActionSheet(props: ActionSheetProps): React.JSX.Element | null {
  // Its own height is where it slides from, so it is measured before it enters.
  const [height, setHeight] = useState<number | null>(null)
  // Remeasured on the next open. Not reset during render: a render rebased by the onLayout
  // update can briefly see `presented` false and would drop the measurement.
  const { presented, shown, answer } = useDialogPresence(props.visible, height !== null, () => {
    setHeight(null)
    props.onExited?.()
  })
  if (!presented) {
    return null
  }
  return (
    <ActionSheetPanel
      {...props}
      onCancel={answer(props.onCancel)}
      actions={props.actions.map((action) => ({
        ...action,
        onPress: answer(destructiveAware(action))
      }))}
      shown={shown}
      height={height}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    />
  )
}

function ActionSheetPanel({
  visible,
  shown,
  height,
  onLayout,
  title,
  actions,
  cancelLabel,
  onCancel
}: ActionSheetProps & {
  shown: boolean
  height: number | null
  onLayout: (event: LayoutChangeEvent) => void
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const margin = screenMargin(window.width)
  const titleId = useId()
  return (
    <DialogModal visible={visible} shown={shown} onCancel={onCancel} scrimLabel={cancelLabel}>
      <View style={[styles.bottom, styles.boxNone]}>
        {/* Remounts once measured so the slide starts from the measured offset. */}
        <SheetMotion key={height === null ? 'measure' : 'live'} offset={height} shown={shown}>
          <View
            onLayout={onLayout}
            role="dialog"
            aria-labelledby={title ? titleId : undefined}
            style={[
              styles.actionSheet,
              styles.boxNone,
              {
                paddingHorizontal: margin,
                paddingBottom: Math.max(insets.bottom, space[4])
              }
            ]}
          >
            <View style={styles.group}>
              {title ? (
                <View style={styles.header}>
                  <Text
                    nativeID={titleId}
                    variant="footnote"
                    tone="mutedForeground"
                    style={styles.centeredText}
                  >
                    {title}
                  </Text>
                </View>
              ) : null}
              {actions.map((action, index) => (
                <View key={action.label}>
                  {title || index > 0 ? <View style={styles.separator} /> : null}
                  <SheetRow
                    label={action.label}
                    tone={action.destructive ? 'dangerText' : 'foreground'}
                    onPress={action.onPress}
                    disabled={!visible}
                  />
                </View>
              ))}
            </View>
            <View style={styles.group}>
              <SheetRow label={cancelLabel} onPress={onCancel} disabled={!visible} cancel />
            </View>
          </View>
        </SheetMotion>
      </View>
    </DialogModal>
  )
}

function SheetMotion({
  offset,
  shown,
  children
}: {
  offset: number | null
  shown: boolean
  children: ReactNode
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const window = useWindowDimensions()
  const reduceMotion = useReduceMotion()
  // Unmeasured, it waits below the screen; Reduce Motion fades it in place instead of sliding.
  const rest = offset ?? window.height
  const motion = useMotionState(
    {
      translateY: shown || (reduceMotion && offset !== null) ? 0 : rest,
      opacity: shown || !reduceMotion ? 1 : 0
    },
    shown ? SHEET_ENTER : DIALOG_EXIT
  )
  return (
    <MotionView ref={motion.ref} style={[styles.boxNone, motion.style]}>
      {children}
    </MotionView>
  )
}

function SheetRow({
  label,
  onPress,
  disabled,
  tone = 'foreground',
  cancel = false
}: {
  label: string
  onPress: () => void
  disabled: boolean
  tone?: 'foreground' | 'dangerText'
  cancel?: boolean
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const colors = useUiColors()
  return (
    <Pressable onPress={onPress} disabled={disabled} role="button" style={styles.row}>
      {({ pressed }) => (
        <>
          <MotionView style={rowHighlightStyle(pressed, colors)} />
          <Text tone={tone} weight={cancel ? 'semibold' : undefined} style={styles.centeredText}>
            {label}
          </Text>
        </>
      )}
    </Pressable>
  )
}
