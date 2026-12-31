import type { List, ListItem } from 'mdast'
import { Square, SquareCheck } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { phoneListMarkerProps } from '#shared/markdown/selection-list-markers'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useSystemTextScale } from '../../../theme/use-system-text-scale'
import type { MarkdownStyles } from '../mobile-markdown-styles'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'
import { listNumberColumn } from './mobile-markdown-list-item-direction'
import { fadeInRef } from '../parsing/mobile-markdown-fade-in'
import { mobileMarkdownStartsInFade } from '../parsing/mobile-markdown-word-fade'

/** Chat keeps numbers as typed. */
const itemNumber = (list: List, item: ListItem, index: number): number =>
  item.data?.value ?? (list.start ?? 1) + index

/** The marker for a quote of the item, since selected text has none. */
export const listMarkerProps = (list: List, item: ListItem, index: number) =>
  phoneListMarkerProps(list.ordered ? `${itemNumber(list, item, index)}. ` : '- ')

/** What leads a list item: its typed number, a drawn bullet, or a GitHub task's read-only box. */
export function MobileMarkdownListMarker({
  list,
  item,
  index,
  numberDigits,
  level,
  rtl,
  ctx
}: {
  list: List
  item: ListItem
  index: number
  /** The list's widest number, in digits (listNumberDigits). */
  numberDigits: number
  /** How many lists hold this one; 0 at the top. */
  level: number
  rtl: boolean
  /** The list's ramp, tone and scale. */
  ctx: MarkdownBlockContext
}): React.JSX.Element {
  const colors = useMobileColors()
  // A new item's marker fades in with its first words, so it never shows on its own.
  const fadeRef = fadeInRef && mobileMarkdownStartsInFade(item, ctx.fade) ? fadeInRef : undefined
  const { styles, textScale, lineSpacing, listMarker: numberStyle } = ctx
  // Drawn marks grow with the system text size too, as the item's own Text does.
  const systemScale = useSystemTextScale()
  const lineHeight = styles.listText.lineHeight * textScale * lineSpacing * systemScale
  if (item.checked != null) {
    const markerSize = styles.markerIcon.width * textScale * systemScale
    return (
      // A GitHub task's read-only box, centred on the item's first line.
      <View
        ref={fadeRef}
        // ARIA props, which react-native-web reads too; a read-only box takes no keyboard stop.
        accessible
        focusable={false}
        role="checkbox"
        aria-checked={Boolean(item.checked)}
        aria-disabled
        style={[styles.taskMarker, { height: lineHeight }]}
      >
        {item.checked ? (
          <SquareCheck size={markerSize} color={colors.accentBlue} strokeWidth={2} />
        ) : (
          <Square size={markerSize} color={colors.textSecondary} strokeWidth={2} />
        )}
      </View>
    )
  }
  if (list.ordered) {
    return (
      <Text
        ref={fadeRef}
        style={[
          numberStyle,
          listNumberColumn(numberDigits, styles.listMarker.fontSize * textScale * systemScale, rtl)
        ]}
      >
        {`${itemNumber(list, item, index)}.`}
      </Text>
    )
  }
  return (
    <MobileMarkdownBullet
      level={level}
      fontSize={styles.listText.fontSize * textScale * systemScale}
      lineHeight={lineHeight}
      rtl={rtl}
      styles={styles}
      fadeRef={fadeRef}
    />
  )
}

/** A list bullet drawn rather than typed, so it sits on its first line's middle in any font: a dot,
 *  then a ring, then a square as lists nest. Its column hangs it close to the words. */
function MobileMarkdownBullet({
  level,
  fontSize,
  lineHeight,
  rtl,
  styles,
  fadeRef
}: {
  /** 0 for a top-level list. */
  level: number
  fontSize: number
  lineHeight: number
  rtl: boolean
  styles: MarkdownStyles
  fadeRef?: (node: unknown) => void
}): React.JSX.Element {
  const shape = level % 3
  // At 16 pt: a 22 pt column, the mark 7 pt in, a 5 pt dot, a 5.5 pt ring, a 4.5 pt square.
  const inset = Math.round(fontSize * 0.44)
  const size = fontSize * (shape === 1 ? 0.34 : shape === 2 ? 0.28 : 0.31)
  return (
    <View
      ref={fadeRef}
      aria-hidden
      style={{
        width: Math.round(fontSize * 1.375),
        height: lineHeight,
        justifyContent: 'center',
        alignItems: rtl ? 'flex-end' : 'flex-start',
        paddingLeft: rtl ? 0 : inset,
        paddingRight: rtl ? inset : 0
      }}
    >
      <View
        style={[
          { width: size, height: size, borderRadius: shape === 2 ? 1 : size / 2 },
          shape === 1 ? [styles.bulletRing, { borderWidth: fontSize * 0.078 }] : styles.bulletMark
        ]}
      />
    </View>
  )
}
