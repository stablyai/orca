import { createContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NavRailSlot } from '../../layout/nav-rail'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { NavBarButton, NavBarButtonGroup } from './NavBarButton'
import { RailMainAction } from './RailMainAction'
import type { SheetHeaderProps } from './SheetHeader'
import { HeaderAction, SHEET_SYMBOLS, type SheetTextAction } from './SheetHeaderAction'

/** Around whole pages that use a sheet's header, such as a bot's: their round buttons stand in the side strip. */
export const SheetHeaderInRailContext = createContext(false)

/** A page's header beside the side strip: its title, and any action that is a word. */
export function RailSheetHeader({
  title,
  titleAccessibilityLabel,
  titleLeading,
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
  belowTitle
}: SheetHeaderProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const round = (action?: SheetTextAction) =>
    action?.symbol && (
      <NavBarButton
        icon={SHEET_SYMBOLS[action.symbol]}
        accessibilityLabel={action.label}
        onPress={action.onPress}
        disabled={action.disabled}
      />
    )
  const first = round(leading ?? (onBack && { ...onBack, symbol: 'back' })) ?? leadingButton
  const others =
    trailingButtons ??
    round(
      onClose && {
        label: t('components.sheetHeader.close', 'Close'),
        onPress: onClose,
        symbol: 'close'
      }
    )
  return (
    <>
      {first ? (
        <NavRailSlot slot="top">
          <NavBarButtonGroup rail>{first}</NavBarButtonGroup>
        </NavRailSlot>
      ) : null}
      {others ? (
        <NavRailSlot slot="actions">
          <NavBarButtonGroup rail>{others}</NavBarButtonGroup>
        </NavRailSlot>
      ) : null}
      {trailing?.symbol ? (
        <RailMainAction {...trailing} icon={SHEET_SYMBOLS[trailing.symbol]} />
      ) : null}
      <View style={styles.header}>
        {leading && !leading.symbol ? <HeaderAction action={leading} emphasis={false} /> : null}
        <Pressable
          style={({ pressed }) => [styles.center, pressed && pressedStyle]}
          onPress={onTitlePress}
          disabled={!onTitlePress}
          accessible={!!onTitlePress}
          accessibilityRole={onTitlePress ? 'header' : undefined}
        >
          <View style={styles.row}>
            {titleLeading}
            <Text
              style={[styles.title, styles.shrink]}
              // One that changes as the page scrolls must not grow.
              numberOfLines={onTitlePress ? 1 : 2}
              accessibilityRole="header"
              accessibilityLabel={titleAccessibilityLabel}
            >
              {title}
            </Text>
          </View>
          {subtitle !== undefined ? (
            <View style={styles.row}>
              {subtitleLeading}
              <Text
                style={[styles.subtitle, styles.shrink]}
                numberOfLines={1}
                accessibilityLabel={subtitleAccessibilityLabel}
              >
                {subtitle}
              </Text>
            </View>
          ) : null}
        </Pressable>
        {trailing && !trailing.symbol ? <HeaderAction action={trailing} emphasis /> : null}
      </View>
      {belowTitle}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // As tall as a bar beside the strip, so a page's title stands where the one it came from did.
  header: {
    minHeight: 48,
    paddingVertical: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  center: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, maxWidth: '100%' },
  shrink: { flexShrink: 1 },
  title: { ...type.navTitle, color: colors.textPrimary },
  subtitle: { ...type.navSubtitle, color: colors.textSecondary }
}))
