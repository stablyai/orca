// One-line person title and row for bot lists: only the name shortens while its standing label stays whole;
// when a sentence tail follows, the tail gives way first and at least 25pt of the name stays.
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { LIST_LEADING_SLOT, LIST_ROW_PADDING, ListRow } from '../components/list/ListGroup'
import { triggerMediumImpact, triggerSelection } from '../platform/haptics/haptics'
import { feedback, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export type MobileBotPersonTitleParts = {
  name: string
  label?: string
  tail?: string
}

export function MobileBotPersonTitle({
  name,
  label,
  tail,
  emphasis
}: MobileBotPersonTitleParts & { emphasis?: 'content' }) {
  const styles = useThemedStyles(stylesSheet)
  const textStyle = emphasis === 'content' ? [styles.title, styles.titleContent] : styles.title
  return (
    <View style={styles.titleRow}>
      <Text style={[textStyle, styles.shrinks, tail ? styles.kept : undefined]} numberOfLines={1}>
        {name}
      </Text>
      {label ? (
        <Text style={[textStyle, styles.suffix]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
      {tail ? (
        <Text style={[textStyle, styles.tail]} numberOfLines={1}>
          {tail}
        </Text>
      ) : null}
    </View>
  )
}

type MobileBotPersonRowProps = {
  title: string
  titleParts?: MobileBotPersonTitleParts
  emphasis?: 'content'
  subtitle?: string
  subtitleLines?: number
  leading?: ReactNode
  accessory?: ReactNode
  selected?: boolean
  disabled?: boolean
  busy?: boolean
  accessibilityRole?: 'button' | 'checkbox'
  accessibilityLabel?: string
  onPress: () => void
  onLongPress?: () => void
}

/** Keeps multi-part person truncation in bot chunks instead of adding props to shared ListRow. */
export function MobileBotPersonRow(props: MobileBotPersonRowProps) {
  if (!props.titleParts) {
    return (
      <ListRow
        title={props.title}
        emphasis={props.emphasis}
        subtitle={props.subtitle}
        subtitleLines={props.subtitleLines}
        leading={props.leading}
        accessory={props.accessory}
        selected={props.selected}
        disabled={props.disabled}
        busy={props.busy}
        accessibilityRole={props.accessibilityRole}
        accessibilityLabel={props.accessibilityLabel}
        onPress={props.onPress}
        onLongPress={props.onLongPress}
      />
    )
  }
  return <MultiPartPersonRow {...props} titleParts={props.titleParts} />
}

function MultiPartPersonRow({
  title,
  titleParts,
  emphasis,
  subtitle,
  subtitleLines = 2,
  leading,
  accessory,
  selected,
  disabled = false,
  busy = false,
  accessibilityRole,
  accessibilityLabel,
  onPress,
  onLongPress
}: MobileBotPersonRowProps & { titleParts: MobileBotPersonTitleParts }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const inertState = busy ? { busy: true, disabled: true } : disabled ? { disabled: true } : {}
  const rowStyle = [
    styles.row,
    subtitle !== undefined && styles.rowTwoLine,
    disabled && styles.disabled
  ]
  return (
    <Pressable
      onPress={() => {
        if (selected === false) {
          triggerSelection()
        }
        onPress()
      }}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
      delayLongPress={onLongPress ? 400 : undefined}
      disabled={inertState.disabled}
      accessibilityRole={accessibilityRole ?? (selected === undefined ? 'button' : 'radio')}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={
        selected === undefined ? inertState : { ...inertState, checked: selected, selected }
      }
      style={({ pressed }) => [...rowStyle, pressed && styles.pressed]}
    >
      {leading !== undefined ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.main}>
        <MobileBotPersonTitle
          name={titleParts.name}
          label={titleParts.label}
          tail={titleParts.tail}
          emphasis={emphasis}
        />
        {subtitle !== undefined ? (
          <Text style={styles.subtitle} numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {accessory}
      {selected ? <Check size={17} color={colors.textPrimary} strokeWidth={2.4} /> : null}
      {selected === false ? <View style={styles.checkSpace} /> : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.sm
  },
  rowTwoLine: { minHeight: 60 },
  pressed: { backgroundColor: colors.translucentFill },
  disabled: { opacity: feedback.disabledOpacity },
  leading: { minWidth: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, minWidth: 0, gap: 2 },
  titleRow: { flexDirection: 'row', minWidth: 0 },
  title: { ...type.rowTitle, fontWeight: '400', color: colors.textPrimary },
  titleContent: { fontWeight: '500' },
  subtitle: { ...type.rowSubtitle, color: colors.textSecondary, flexShrink: 1 },
  shrinks: { flexShrink: 1 },
  suffix: { flexShrink: 0 },
  tail: { flexShrink: 1000, minWidth: 0 },
  kept: { minWidth: 25 },
  checkSpace: { width: 17 }
}))
