// What a capsule, card or notification row opens: its details in the chat's event sheet, with a
// close that can run something once the sheet is gone (opening another page in its place).
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { sheetPrimaryButtonStylesSheet } from '../../../../components/sheets/SheetPrimaryButton'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatEventSheet } from '../messages/MobileNativeChatEventSheet'

export type MobileNativeChatSheetClose = (after?: () => void) => void

export function useMobileNativeChatDetailsSheet(): {
  open: boolean
  show: () => void
  close: MobileNativeChatSheetClose
  onAfterClose: () => void
} {
  const [open, setOpen] = useState(false)
  const after = useRef<(() => void) | null>(null)
  const show = useCallback(() => setOpen(true), [])
  const close = useCallback((then?: () => void) => {
    after.current = then ?? null
    setOpen(false)
  }, [])
  const onAfterClose = useCallback(() => {
    const then = after.current
    after.current = null
    then?.()
  }, [])
  return useMemo(() => ({ open, show, close, onAfterClose }), [open, show, close, onAfterClose])
}

export function MobileNativeChatDetailsSheet({
  sheet,
  title,
  subtitle,
  children
}: {
  sheet: ReturnType<typeof useMobileNativeChatDetailsSheet>
  title: string
  subtitle?: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <MobileNativeChatEventSheet
      visible={sheet.open}
      onClose={() => sheet.close()}
      onAfterClose={sheet.onAfterClose}
      title={title}
      subtitle={subtitle}
    >
      {children}
    </MobileNativeChatEventSheet>
  )
}

/** Groups of rows in a details sheet: the drawer already insets them, so they step out of the body's. */
export function MobileNativeChatSheetGroups({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  return <View style={{ marginHorizontal: -spacing.lg, gap: spacing.md }}>{children}</View>
}

/** A quiet line under a sheet's rows, starting where their words do. */
export function MobileNativeChatSheetNote({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return <Text style={styles.note}>{children}</Text>
}

/** A sheet's full-width filled choice that isn't the commit, e.g. Open memory or Remove. */
export function MobileNativeChatSheetButton({
  label,
  onPress,
  icon: Icon,
  disabled = false,
  pending = false,
  destructive = false
}: {
  label: string
  onPress: () => void
  icon?: LucideIcon
  disabled?: boolean
  pending?: boolean
  destructive?: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const base = useThemedStyles(sheetPrimaryButtonStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const ink = destructive ? colors.statusRed : colors.textPrimary
  return (
    <MobilePendingButton
      label={label}
      icon={Icon ? <Icon size={17} color={ink} strokeWidth={2} /> : undefined}
      style={[base.button, styles.button]}
      labelStyle={[styles.label, { color: ink }]}
      spinnerColor={ink}
      pending={pending}
      disabled={disabled}
      onPress={onPress}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: { backgroundColor: colors.sheetGroup },
  label: type.button,
  note: { ...type.meta, paddingHorizontal: spacing.lg, color: colors.textMuted }
}))
