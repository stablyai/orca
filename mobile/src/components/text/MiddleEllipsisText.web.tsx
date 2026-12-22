// The page's text engine ellipsizes only at the end, so the line is measured and shortened here.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, type HostInstance, type StyleProp, type TextStyle } from 'react-native'
import { emailEllipsis, middleEllipsis } from '../../../../src/shared/text/middle-ellipsis'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'

let measureContext: CanvasRenderingContext2D | null | undefined

function textWidth(text: string, font: string): number | null {
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext) {
    return null
  }
  measureContext.font = font
  return measureContext.measureText(text).width
}

type Box = { width: number; font: string }

// Rows remount (a list re-keyed, a row going busy and back); the same line in the same box reuses its cut.
const CUT_CACHE_LIMIT = 1_024
const cuts = new Map<string, string | null>()
// DOM box width and canvas measureText can differ by a fraction of a pixel on exact-fit text.
const EXACT_FIT_TOLERANCE_PX = 0.5
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes textOverflow to CSS; RN's type omits it.
const MEASURED_TEXT_STYLE = { textOverflow: 'clip' } as TextStyle

function cutToFit(text: string, email: boolean, box: Box, locale: string): string | null {
  const key = `${email ? 'e' : 'm'}\u0000${box.font}\u0000${box.width}\u0000${locale}\u0000${text}`
  const cached = cuts.get(key)
  if (cached !== undefined) {
    return cached
  }
  const fullWidth = textWidth(text, box.font)
  // No canvas: leave text whole so plain CSS end truncation stays active.
  const cut =
    fullWidth === null
      ? null
      : fullWidth <= box.width + EXACT_FIT_TOLERANCE_PX
        ? text
        : (email ? emailEllipsis : middleEllipsis)(
            text,
            (candidate) => (textWidth(candidate, box.font) ?? 0) <= box.width,
            locale
          )
  if (cuts.size >= CUT_CACHE_LIMIT) {
    cuts.delete(cuts.keys().next().value ?? '')
  }
  cuts.set(key, cut)
  return cut
}

export function MiddleEllipsisText({
  text,
  email = false,
  style
}: {
  text: string
  /** Keep an email's name whole and cut its domain. */
  email?: boolean
  style?: StyleProp<TextStyle>
}) {
  const locale = intlLocaleFor(useMobileUiLocale())
  const node = useRef<HostInstance>(null)
  const [box, setBox] = useState<Box | null>(null)
  const measure = useCallback(() => {
    const element: unknown = node.current
    if (!(element instanceof HTMLElement)) {
      return
    }
    const computed = getComputedStyle(element)
    // Fractional, as the text is laid out: a rounded width lets a candidate overflow by a pixel.
    const width =
      element.getBoundingClientRect().width -
      Number.parseFloat(computed.paddingLeft) -
      Number.parseFloat(computed.paddingRight)
    const font =
      computed.font ||
      `${computed.fontStyle} ${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}`
    setBox((previous) =>
      previous?.width === width && previous.font === font ? previous : { width, font }
    )
  }, [])
  // A weight or size change (a row gaining its subtitle) keeps the box, so layout alone won't remeasure.
  const flat = StyleSheet.flatten(style)
  const fontKey = `${flat?.fontWeight ?? ''}|${flat?.fontSize ?? ''}|${flat?.fontFamily ?? ''}`
  useLayoutEffect(measure, [measure, fontKey])
  const measured = useMemo(
    () => (box === null ? null : cutToFit(text, email, box, locale)),
    [box, email, locale, text]
  )
  const shown = measured ?? text
  // End truncation until measured; once measured, clip so subpixel rounding never paints a browser ellipsis.
  return (
    <Text
      ref={node}
      style={measured === null ? style : [style, MEASURED_TEXT_STYLE]}
      numberOfLines={1}
      onLayout={measure}
      accessibilityLabel={shown === text ? undefined : text}
    >
      {shown}
    </Text>
  )
}
