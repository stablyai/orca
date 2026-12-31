import { Fragment, isValidElement, useContext, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useLargeSystemText } from '../../theme/use-large-system-text'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useStartTick } from '../../platform/haptics/start-tick'
import { useDrawerPageBack } from '../bottom-drawer/bottom-drawer-modal-host-scope'
import { ControlSwap, SwapFace } from '../motion/ControlSwap'
import { NAV_BAR_BUTTON_SIZE, NavBarButton, NavBarButtonOnSheetContext } from './NavBarButton'
import { SheetPageBarContext, useSheetPageTop } from './sheet-page-scroll'

type SheetTextAction = { label: string; onPress: () => void; disabled?: boolean; busy?: boolean }

type SheetHeaderProps = {
  /** Text, or Text-compatible nodes such as a fork's marked name. */
  title: ReactNode
  /** What a screen reader hears for a title that is not plain text. */
  titleAccessibilityLabel?: string
  /** A small mark before the title, e.g. a group's faces, as NavBar's. */
  titleLeading?: ReactNode
  titleAboveActions?: boolean
  /** With titleAboveActions: what the sheet is about, between the title and the actions. */
  belowTitle?: ReactNode
  subtitle?: string
  /** What a screen reader hears for the subtitle, e.g. a time in full. */
  subtitleAccessibilityLabel?: string
  /** A small mark before the subtitle, e.g. a status icon. */
  subtitleLeading?: ReactNode
  /** Tapping the title block, e.g. to scroll the page back to its top. */
  onTitlePress?: () => void
  /** "Cancel" or "Reset"; omit for a plain list sheet. `takesBack` when it leaves a page pushed inside the sheet. */
  leading?: SheetTextAction & { takesBack?: boolean }
  /** A back chevron instead of a leading text action, on a page pushed inside the sheet. It takes the system's Back too. */
  onBack?: { label: string; onPress: () => void; size?: number; disabled?: boolean }
  /** One NavBarButton in the leading slot, for a sheet with no back or text action there. */
  leadingButton?: ReactNode
  /** "Done" or the sheet's commit, in bold. */
  trailing?: SheetTextAction
  /** A close button instead of a text action, for sheets that only show things. */
  onClose?: () => void
  /** Up to two NavBarButtons instead of a trailing text action, for a sheet whose actions are icons. */
  trailingButtons?: ReactNode
}

/** A single round button, not a fragment of two. */
function oneButton(node: ReactNode): boolean {
  return isValidElement(node) && node.type !== Fragment
}

// The one sheet header: a centred title, with a text action or a round button on either side.
export function SheetHeader({
  title,
  titleLeading,
  titleAccessibilityLabel,
  subtitle,
  subtitleAccessibilityLabel,
  subtitleLeading,
  onTitlePress,
  leading,
  onBack,
  leadingButton,
  trailing,
  onClose,
  trailingButtons,
  titleAboveActions,
  belowTitle
}: SheetHeaderProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  useSheetPageTop(typeof title === 'string' ? title : (titleAccessibilityLabel ?? ''))
  const bar = useContext(SheetPageBarContext)
  const back = leading?.takesBack ? leading : onBack
  useDrawerPageBack(back ? () => !back.disabled && back.onPress() : null)
  const hasTextAction = Boolean(leading || trailing)
  const largeText = useLargeSystemText()
  // Two words leave a large title no room between them.
  const titleAbove =
    titleAboveActions ||
    (largeText && Boolean(leading && trailing) && !titleLeading && !onTitlePress)
  const titleLines = largeText ? 2 : 1
  // Sides as narrow as one round button when that's all either holds, so the title gets the room.
  const narrow =
    !hasTextAction &&
    (leadingButton === undefined || oneButton(leadingButton)) &&
    (trailingButtons === undefined || oneButton(trailingButtons))
  const side = [styles.side, narrow && styles.sideNarrow, hasTextAction && styles.textSide]
  const center = [styles.center, !hasTextAction && styles.centerFill]
  return (
    <NavBarButtonOnSheetContext value>
      <View
        style={
          bar && [
            styles.bar,
            PINNED,
            { marginHorizontal: -bar.inset, paddingHorizontal: bar.inset }
          ]
        }
      >
        {titleAbove ? (
          <View style={styles.heading}>
            <Text
              style={styles.title}
              numberOfLines={titleLines}
              accessibilityRole="header"
              accessibilityLabel={titleAccessibilityLabel}
            >
              {title}
            </Text>
            {subtitle !== undefined ? (
              <Text
                style={styles.subtitle}
                numberOfLines={1}
                accessibilityLabel={subtitleAccessibilityLabel}
              >
                {subtitle}
              </Text>
            ) : null}
          </View>
        ) : null}
        {titleAbove ? belowTitle : null}
        <View style={styles.header}>
          <View style={side}>
            {leading ? (
              <TextAction action={leading} emphasis={false} />
            ) : onBack ? (
              <NavBarButton
                icon={ChevronLeft}
                accessibilityLabel={onBack.label}
                onPress={onBack.onPress}
                size={onBack.size}
                disabled={onBack.disabled}
              />
            ) : (
              (leadingButton ?? null)
            )}
          </View>
          {!titleAbove ? (
            // Without onTitlePress it is disabled and takes no touches, as a View. With it, screen readers hear
            // one header (title and subtitle) that a double tap activates.
            <Pressable
              style={({ pressed }) => [center, pressed && pressedStyle]}
              onPress={onTitlePress}
              disabled={!onTitlePress}
              accessible={!!onTitlePress}
              accessibilityRole={onTitlePress ? 'header' : undefined}
            >
              {title && titleLeading ? (
                <View style={styles.titleRow}>
                  {titleLeading}
                  <Text
                    style={[styles.title, styles.titleShrink]}
                    numberOfLines={titleLines}
                    accessibilityRole="header"
                    accessibilityLabel={titleAccessibilityLabel}
                  >
                    {title}
                  </Text>
                </View>
              ) : title ? (
                <Text
                  style={styles.title}
                  numberOfLines={titleLines}
                  accessibilityRole="header"
                  accessibilityLabel={titleAccessibilityLabel}
                >
                  {title}
                </Text>
              ) : null}
              {subtitle !== undefined ? (
                <View style={styles.titleRow}>
                  {subtitleLeading}
                  <Text
                    style={[styles.subtitle, styles.titleShrink]}
                    numberOfLines={1}
                    accessibilityLabel={subtitleAccessibilityLabel}
                  >
                    {subtitle}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          ) : (
            <View style={center} />
          )}
          <View style={[...side, styles.trailing]}>
            {trailing ? <TextAction action={trailing} emphasis /> : (trailingButtons ?? null)}
            {onClose && !trailing && !trailingButtons ? (
              <NavBarButton
                icon={X}
                accessibilityLabel={t('components.sheetHeader.close', 'Close')}
                onPress={onClose}
              />
            ) : null}
          </View>
        </View>
        {bar ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.divider, { opacity: bar.dividerOpacity }]}
          />
        ) : null}
      </View>
    </NavBarButtonOnSheetContext>
  )
}

function TextAction({ action, emphasis }: { action: SheetTextAction; emphasis: boolean }) {
  const notePress = useStartTick(action.busy === true)
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={() => {
        notePress()
        action.onPress()
      }}
      disabled={action.disabled || action.busy}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: action.disabled === true, busy: action.busy === true }}
      style={({ pressed }) => [
        styles.action,
        pressed && styles.actionPressed,
        action.disabled && styles.actionDisabled
      ]}
    >
      <View style={styles.actionPad} />
      {/* Hidden, not gone: the header keeps its layout while the spinner stands over the word. */}
      <SwapFace shown={!action.busy} style={styles.actionFace}>
        <Text style={[styles.actionLabel, emphasis && styles.actionEmphasis]} numberOfLines={1}>
          {action.label}
        </Text>
      </SwapFace>
      <View pointerEvents="none" style={styles.actionSpinner}>
        <ControlSwap swapKey={action.busy ? 'busy' : 'idle'} icon>
          {action.busy ? <ActivityIndicator size="small" color={colors.textPrimary} /> : null}
        </ControlSwap>
      </View>
      <View style={styles.actionPad} />
    </Pressable>
  )
}

const PINNED: StyleProp<ViewStyle> = Platform.select({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes this CSS value through; web only.
  web: { position: 'sticky' as 'relative', top: 0 }
})

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { zIndex: 1, backgroundColor: colors.sheetSurface },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  heading: { alignItems: 'center', paddingTop: spacing.sm, paddingHorizontal: spacing.md },
  // The sheet's groupInset already sets the edge: its buttons line up with the groups below.
  header: {
    minHeight: 52,
    paddingVertical: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center'
  },
  side: {
    width: 84,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  // Split the space the title leaves equally, even when only one side has a label.
  textSide: { flexGrow: 1 },
  sideNarrow: { width: NAV_BAR_BUTTON_SIZE + spacing.sm },
  trailing: {
    justifyContent: 'flex-end'
  },
  centerFill: { flex: 1 },
  center: {
    flexShrink: 1,
    minWidth: 0,
    alignItems: 'center'
  },
  title: {
    ...type.navTitle,
    color: colors.textPrimary,
    textAlign: 'center'
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '100%'
  },
  titleShrink: { flexShrink: 1 },
  subtitle: {
    ...type.navSubtitle,
    color: colors.textSecondary
  },
  // Give up the extra padding before truncating a long action.
  actionPad: { width: spacing.sm, flexShrink: 1 },
  action: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.control,
    justifyContent: 'center'
  },
  // bgRaised is the light sheet's own color; the translucent fill reads on both themes.
  actionPressed: {
    backgroundColor: colors.translucentFill
  },
  actionDisabled: {
    opacity: feedback.disabledOpacity
  },
  actionFace: { maxWidth: '100%' },
  actionLabel: {
    ...type.navAction,
    flexShrink: 0,
    color: colors.textPrimary
  },
  actionEmphasis: {
    fontWeight: '600'
  },
  actionSpinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }
}))
