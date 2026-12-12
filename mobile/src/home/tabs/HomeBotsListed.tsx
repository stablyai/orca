import { View } from 'react-native'
import { MobileHomeBotRow, MobileHomeBotRows } from '../bots/MobileHomeBotRow'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** Phone stays one column. A wide iPad uses two, and a large landscape iPad uses three. */
export function homeBotsColumnCount(width: number, wide: boolean): number {
  if (!wide) {
    return 1
  }
  return width >= 1180 ? 3 : 2
}

export function HomeBotsListed(props: {
  shown: readonly HomeBotRow[]
  computers: readonly { placeKey: string; label: string; rows: HomeBotRow[] }[]
  grouped: boolean
  columns: number
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  if (props.columns > 1) {
    if (props.shown.length === 0) {
      return null
    }
    if (!props.grouped) {
      return (
        <View style={styles.onlyGroup}>
          <HomeBotsGrid rows={props.shown} columns={props.columns} onOpen={props.onOpen} />
        </View>
      )
    }
    return (
      <>
        {props.computers.map((computer, index) => (
          <View key={computer.placeKey}>
            <MobileHomeSectionHeading
              title={computer.label}
              count={computer.rows.length}
              first={index === 0}
            />
            <HomeBotsGrid rows={computer.rows} columns={props.columns} onOpen={props.onOpen} />
          </View>
        ))}
      </>
    )
  }
  if (props.grouped) {
    return (
      <>
        {props.computers.map((computer, index) => (
          <View key={computer.placeKey}>
            <MobileHomeSectionHeading
              title={computer.label}
              count={computer.rows.length}
              first={index === 0}
            />
            <View style={list.group}>
              <MobileHomeBotRows rows={computer.rows} grouped onOpen={props.onOpen} />
            </View>
          </View>
        ))}
      </>
    )
  }
  if (props.shown.length === 0) {
    return null
  }
  return (
    <View style={[list.group, styles.onlyGroup]}>
      <MobileHomeBotRows rows={props.shown} grouped onOpen={props.onOpen} />
    </View>
  )
}

/** The same rows, side by side, so an iPad does not keep one phone-width column. */
function HomeBotsGrid(props: {
  rows: readonly HomeBotRow[]
  columns: number
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  // A hair under an even split, so rounding cannot wrap the last column onto its own row.
  const width = `${(100 / props.columns - 0.05).toFixed(4)}%`
  return (
    <View style={styles.grid}>
      {props.rows.map((row) => (
        <View key={row.key} style={[styles.cell, { width }]}>
          <View style={list.group}>
            <MobileHomeBotRow row={row} divider={false} grouped onOpen={props.onOpen} />
          </View>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  onlyGroup: { marginTop: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { padding: spacing.xs }
}))
