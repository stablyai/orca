import { Text, type StyleProp, type TextStyle } from 'react-native'

/** One line that loses its middle, not its end, when it doesn't fit. Native text cuts evenly itself;
 *  the page measures, and keeps an email's name whole (MiddleEllipsisText.web.tsx). */
export function MiddleEllipsisText({
  text,
  style
}: {
  text: string
  email?: boolean
  style?: StyleProp<TextStyle>
}) {
  return (
    <Text style={style} numberOfLines={1} ellipsizeMode="middle">
      {text}
    </Text>
  )
}
