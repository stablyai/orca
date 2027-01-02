import { StyleSheet, Text, View } from 'react-native'
import { PrStateIcon } from '../../source-control/review/status/PrStateIcon'
import { type } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { prStateColor } from './WorktreeMetaGlyphs'

/** A workspace's pull request after its row's name: the state's glyph and the number, in its color. */
export function RowPullRequest(props: {
  number: number
  state: string
  /** A sleeping row's number dims; the glyph keeps the state's color. */
  numberColor?: string
}) {
  const colors = useMobileColors()
  const color = prStateColor(props.state, colors)
  return (
    <View style={styles.mark}>
      <PrStateIcon state={props.state} size={14} color={color} />
      <Text style={[styles.number, { color: props.numberColor ?? color }]}>{props.number}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  mark: { flexDirection: 'row', alignItems: 'center', gap: 1, flexShrink: 0 },
  number: { ...type.meta, fontWeight: '500' }
})
