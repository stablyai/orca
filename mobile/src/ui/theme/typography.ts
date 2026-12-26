import { StyleSheet, type TextProps, type TextStyle } from 'react-native'
import { mediumWeight, monoFontFamily, sansFontFamily, semiboldWeight } from './typography-fonts'

// Typography: Apple HIG Dynamic Type at the default Large size, SF Pro, no letter-spacing.
export const fontWeight = {
  regular: '400',
  medium: mediumWeight,
  semibold: semiboldWeight,
  bold: '700'
} as const satisfies Record<string, TextStyle['fontWeight']>

export type TextVariant =
  | 'display'
  | 'title'
  | 'headline'
  | 'body'
  | 'subhead'
  | 'footnote'
  | 'caption'
  | 'mono'

export const textVariants = StyleSheet.create({
  display: {
    fontFamily: sansFontFamily,
    fontSize: 28,
    lineHeight: 34,
    fontWeight: fontWeight.bold
  },
  title: {
    fontFamily: sansFontFamily,
    fontSize: 20,
    lineHeight: 25,
    fontWeight: fontWeight.semibold
  },
  headline: {
    fontFamily: sansFontFamily,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: fontWeight.semibold
  },
  body: {
    fontFamily: sansFontFamily,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: fontWeight.regular
  },
  subhead: {
    fontFamily: sansFontFamily,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: fontWeight.regular
  },
  footnote: {
    fontFamily: sansFontFamily,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: fontWeight.regular
  },
  caption: {
    fontFamily: sansFontFamily,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: fontWeight.regular
  },
  mono: { fontFamily: monoFontFamily, fontSize: 13, lineHeight: 18, fontWeight: fontWeight.regular }
})

// iOS grows each style on its own Dynamic Type curve; Android and the page ignore the prop.
export const dynamicTypeRamp: Readonly<
  Record<TextVariant, NonNullable<TextProps['dynamicTypeRamp']>>
> = {
  display: 'title1',
  title: 'title3',
  headline: 'headline',
  body: 'body',
  subhead: 'subheadline',
  footnote: 'footnote',
  caption: 'caption1',
  mono: 'footnote'
}
