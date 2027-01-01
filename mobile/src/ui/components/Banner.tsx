import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Platform, Pressable, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type IconTone } from '../icons/Icon'
import {
  Alert02Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon
} from '../icons/icon-set'
import { pressScaleDimStyle } from '../motion/press-motion'
import { hitTarget, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text, type TextTone } from './Text'
import { TextAction } from './TextAction'

export type BannerTone = 'info' | 'warning' | 'danger' | 'success'

// Radix soft: the tone's *-text on its *-subtle surface (the surfaces are in the sheet).
const TONES = {
  info: { text: 'infoText', icon: 'infoText', glyph: InformationCircleIcon },
  warning: { text: 'warningText', icon: 'warningText', glyph: Alert02Icon },
  danger: { text: 'dangerText', icon: 'destructive', glyph: CancelCircleIcon },
  success: { text: 'successText', icon: 'successText', glyph: CheckmarkCircle02Icon }
} as const satisfies Record<BannerTone, { text: TextTone; icon: IconTone; glyph: IconSvgObject }>

// The 20 ✕ sits in a 44 target that reaches into the banner's padding, so the drawing doesn't move.
const DISMISS_INSET = (hitTarget - 20) / 2
// Android's 48 dp target around the 44.
const ANDROID_HIT_SLOP = Platform.OS === 'android' ? 2 : undefined

const sheet = uiStyleSheet(({ colors }) => ({
  banner: {
    flexDirection: 'row',
    gap: space[3],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.lg
  },
  info: { backgroundColor: colors.infoSubtle },
  warning: { backgroundColor: colors.warningSubtle },
  danger: { backgroundColor: colors.dangerSubtle },
  success: { backgroundColor: colors.successSubtle },
  body: { flex: 1, minWidth: 0, gap: space[1] },
  action: { alignItems: 'flex-start', paddingTop: space[1] },
  dismiss: {
    width: hitTarget,
    height: hitTarget,
    margin: -DISMISS_INSET,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))

type BannerAction = { label: string; onPress: () => void }

export type BannerProps = {
  tone: BannerTone
  title: string
  message: string
  // One text action; it also exists elsewhere on the screen.
  action?: BannerAction
  // Leave out for critical banners, which can't be dismissed. The label is read by screen readers.
  dismiss?: BannerAction
}

// Goes at the top of the page or section it is about, one per page.
export function Banner({ tone, title, message, action, dismiss }: BannerProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const spec = TONES[tone]
  return (
    <View style={[styles.banner, styles[tone]]}>
      <Icon icon={spec.glyph} size={20} tone={spec.icon} />
      <View style={styles.body}>
        <Text variant="subhead" weight="semibold" tone={spec.text}>
          {title}
        </Text>
        <Text variant="subhead">{message}</Text>
        {action ? (
          <View style={styles.action}>
            <TextAction
              label={action.label}
              onPress={action.onPress}
              tone="foreground"
              weight="semibold"
            />
          </View>
        ) : null}
      </View>
      {dismiss ? (
        <Pressable
          onPress={dismiss.onPress}
          hitSlop={ANDROID_HIT_SLOP}
          role="button"
          aria-label={dismiss.label}
          style={styles.dismiss}
        >
          {({ pressed }) => (
            <MotionView style={pressScaleDimStyle(pressed, reduceMotion)}>
              <Icon icon={Cancel01Icon} size={20} tone="secondary" />
            </MotionView>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}
