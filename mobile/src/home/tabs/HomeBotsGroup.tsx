import { memo, useMemo, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useThemedStyles } from '../../theme/themed-styles'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { MobileHomeBotRows } from '../bots/MobileHomeBotRow'
import { homeListStylesSheet } from '../home-list-styles'
import { HOME_BOTS_COLUMN_GAP, splitIntoColumns } from './home-bots-columns'

/** A card of bots; on a wide window, side-by-side cards read down each column in list order. */
export const HomeBotsGroup = memo(function HomeBotsGroup(props: {
  rows: readonly HomeBotRow[]
  /** Absent on a phone-width window: one card. */
  columns?: number
  style?: StyleProp<ViewStyle>
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const { rows, columns } = props
  const tracks = useMemo(
    () =>
      columns
        ? splitIntoColumns(rows, columns).map((track, i) => ({ key: `col-${i}`, rows: track }))
        : null,
    [rows, columns]
  )
  if (!tracks) {
    return (
      <View style={[list.group, props.style]}>
        <MobileHomeBotRows rows={rows} grouped onOpen={props.onOpen} />
      </View>
    )
  }
  // Every track keeps its width, so a short group's cards line up with the rest and don't widen as search narrows.
  return (
    <View style={[styles.columns, props.style]}>
      {tracks.map((track) => (
        <View key={track.key} style={styles.track}>
          {track.rows.length > 0 ? (
            <View style={list.group}>
              <MobileHomeBotRows rows={track.rows} grouped onOpen={props.onOpen} />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  )
})

/** On a wide window, prose and single rows keep the content column instead of spanning the bot columns. */
export function ReadableWidth(props: { centered?: boolean; children: ReactNode }) {
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  if (!isWideLayout) {
    return props.children
  }
  return (
    <View
      style={[{ maxWidth: contentMaxWidth }, styles.readable, props.centered && styles.centered]}
    >
      {props.children}
    </View>
  )
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: HOME_BOTS_COLUMN_GAP },
  track: { flex: 1, minWidth: 0 },
  readable: { width: '100%' },
  centered: { alignSelf: 'center' }
})
