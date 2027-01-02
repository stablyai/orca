import { useState, type ComponentProps } from 'react'
import { Text, type TextStyle } from 'react-native'

type Line = { text: string; width: number }

// Where a line may break: at a space, or after any Chinese or Japanese character.
const BREAK = /\s+|(?<=[\u3000-\u9fff\uff00-\uffef])/

/** The narrowest width that surely still holds both lines; null when there aren't two. */
function evenWidth(lines: readonly Line[]): number | null {
  if (lines.length !== 2) {
    return null
  }
  const text = lines.map((line) => line.text).join('')
  const width = lines[0].width + lines[1].width
  const longestPart = Math.max(...text.split(BREAK).map((part) => part.length))
  return Math.ceil(width / 2 + ((width / text.length) * longestPart) / 2)
}

/** Breaks a text of two lines near its middle: iOS has no balanced wrapping. Key it by its text. */
export function EvenLinesText({
  style,
  ...props
}: Omit<ComponentProps<typeof Text>, 'style'> & { style: TextStyle }) {
  const [maxWidth, setMaxWidth] = useState<number | null>(null)
  // The lines are measured without the text's own padding and border, which the width includes.
  const edges = 2 * (Number(style.paddingHorizontal ?? 0) + (style.borderWidth ?? 0))
  return (
    <Text
      {...props}
      style={[style, maxWidth !== null && { maxWidth: maxWidth + edges, textAlign: 'center' }]}
      // Measured once, at full width, so the result never feeds itself.
      onTextLayout={
        maxWidth === null
          ? ({ nativeEvent }) => setMaxWidth(evenWidth(nativeEvent.lines))
          : undefined
      }
    />
  )
}
