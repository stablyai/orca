import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { Icon } from '../icons/Icon'
import { ArrowRight01Icon, Tick02Icon } from '../icons/icon-set'
import { rowHighlightStyle } from '../motion/press-motion'
import { radius, screenMargin, space } from '../theme/tokens'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import { StatusLabel, type StatusLabelProps } from './Badge'
import { useListPlacement } from './ListSection'
import { Switch } from './Switch'
import { Text, type TextTone } from './Text'

const ICON = 20
const TILE = 40
const GAP = space[3]

const sheet = uiStyleSheet(({ colors }) => ({
  // One line: 12 + 22 + 12, never under 44.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: GAP,
    minHeight: space[11],
    paddingVertical: space[3]
  },
  // The 31 switch would make 12 + 31 + 12; 6 around the row and 6 around the label keeps it at 44.
  toggleRow: { paddingVertical: 6 },
  toggleLabel: { paddingVertical: 6 },
  title: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  // Not in Paper: a long detail truncates at half the row instead of pushing the title out.
  detail: { flexShrink: 1, maxWidth: '50%' },
  tile: {
    width: TILE,
    height: TILE,
    flexShrink: 0,
    borderRadius: radius.md,
    backgroundColor: colors.fill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Time sits on the title's first line (2 + 18 against 22), the status label under it.
  meta: {
    alignSelf: 'flex-start',
    flexShrink: 0,
    alignItems: 'flex-end',
    gap: space[0.5],
    paddingTop: space[0.5]
  },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator }
}))

type CommonProps = {
  title: string
  // Shown at 20 on one-line rows and in a 40 tile on two-line rows.
  icon?: IconSvgObject
  // An empty icon slot, so the title lines up with icon rows in the same section.
  indented?: boolean
  // Dimmed to faint and kept in place, never removed.
  disabled?: boolean
}

export type ListRowProps = CommonProps &
  (
    | { variant: 'navigation'; onPress: () => void; detail?: string }
    // Saves at once; the switch is the control, not the row.
    | { variant: 'toggle'; value: boolean; onValueChange: (value: boolean) => void }
    // One choice of several; the selected row shows a checkmark.
    | { variant: 'selectable'; selected: boolean; onPress: () => void }
    | { variant: 'action'; onPress: () => void }
    // Confirm before acting; goes in the last section.
    | { variant: 'destructive'; onPress: () => void }
    | {
        variant: 'twoLine'
        onPress: () => void
        // Clamps at 2 lines.
        subtitle: string
        time?: string
        status?: StatusLabelProps
      }
  )

const TITLE_TONE: Partial<Record<ListRowProps['variant'], TextTone>> = {
  action: 'brandText',
  destructive: 'dangerText'
}

/** UIListContentConfiguration-style row: leading icon, title, trailing accessory. */
export function ListRow(props: ListRowProps): React.JSX.Element {
  const s = useUiStyles(sheet)
  const colors = useUiColors()
  const { grouped, separated } = useListPlacement()
  const margin = screenMargin(useWindowDimensions().width)
  const { title, icon, indented = false, disabled = false } = props
  const twoLine = props.variant === 'twoLine'
  // Grouped rows inset 16 inside their card; plain rows take the screen margin.
  const inset = grouped ? space[4] : margin
  const leadingWidth = icon || indented ? (twoLine ? TILE : ICON) + GAP : 0
  const muted: TextTone = disabled ? 'faintForeground' : 'mutedForeground'

  const leading = icon ? (
    twoLine ? (
      <View style={s.tile}>
        <Icon icon={icon} size={ICON} tone={disabled ? 'disabled' : 'secondary'} />
      </View>
    ) : (
      <Icon icon={icon} size={ICON} tone={disabled ? 'disabled' : 'secondary'} />
    )
  ) : indented ? (
    <View style={{ width: twoLine ? TILE : ICON }} />
  ) : null

  const titleText = (
    <Text
      variant="body"
      weight={twoLine ? 'semibold' : undefined}
      tone={disabled ? 'faintForeground' : (TITLE_TONE[props.variant] ?? 'foreground')}
      numberOfLines={twoLine ? 1 : undefined}
      style={props.variant === 'toggle' || twoLine ? undefined : s.title}
    >
      {title}
    </Text>
  )

  const separator = separated ? (
    <View style={{ paddingLeft: inset + leadingWidth }}>
      <View style={s.separator} />
    </View>
  ) : null

  if (props.variant === 'toggle') {
    return (
      <View>
        <View style={[s.row, s.toggleRow, { paddingHorizontal: inset }]}>
          {leading}
          {/* The switch carries the title as its label, so screen readers stop once. */}
          <View aria-hidden style={[s.title, s.toggleLabel]}>
            {titleText}
          </View>
          <Switch
            value={props.value}
            onValueChange={props.onValueChange}
            accessibilityLabel={title}
            disabled={disabled}
          />
        </View>
        {separator}
      </View>
    )
  }

  let body: ReactNode = titleText
  let trailing: ReactNode = null
  if (props.variant === 'navigation') {
    trailing = (
      <>
        {props.detail ? (
          <Text variant="body" tone={muted} numberOfLines={1} style={s.detail}>
            {props.detail}
          </Text>
        ) : null}
        <Icon icon={ArrowRight01Icon} size={ICON} tone="disabled" />
      </>
    )
  } else if (props.variant === 'selectable') {
    trailing = props.selected ? (
      <Icon icon={Tick02Icon} size={ICON} tone={disabled ? 'disabled' : 'brandText'} />
    ) : null
  } else if (props.variant === 'twoLine') {
    body = (
      <View style={s.title}>
        {titleText}
        <Text variant="subhead" tone={muted} numberOfLines={2}>
          {props.subtitle}
        </Text>
      </View>
    )
    trailing =
      props.time || props.status ? (
        <View style={s.meta}>
          {props.time ? (
            <Text variant="footnote" tone={muted}>
              {props.time}
            </Text>
          ) : null}
          {props.status ? <StatusLabel {...props.status} /> : null}
        </View>
      ) : null
  }

  return (
    <Pressable
      onPress={props.onPress}
      disabled={disabled}
      {...(props.variant === 'selectable'
        ? { accessibilityRole: 'radio' as const, 'aria-checked': props.selected }
        : { role: 'button' as const })}
    >
      {({ pressed }) => (
        <>
          <MotionView style={rowHighlightStyle(pressed, colors)} />
          <View style={[s.row, { paddingHorizontal: inset }]}>
            {leading}
            {body}
            {trailing}
          </View>
          {separator}
        </>
      )}
    </Pressable>
  )
}
