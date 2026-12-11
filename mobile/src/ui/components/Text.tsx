import { useContext, type ComponentPropsWithRef } from 'react'
import { StyleSheet, Text as NativeText } from 'react-native'
import type { UiColorName } from '../theme/tokens'
import { dynamicTypeRamp, fontWeight, textVariants, type TextVariant } from '../theme/typography'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { TextAncestorContext } from './text-ancestor'

// The colour roles text takes on the Paper boards; *-foreground tones sit on their filled surface.
export type TextTone = Extract<
  UiColorName,
  | 'foreground'
  | 'mutedForeground'
  | 'faintForeground'
  | 'brandText'
  | 'successText'
  | 'warningText'
  | 'dangerText'
  | 'infoText'
  | 'primaryForeground'
  | 'brandForeground'
  | 'warningForeground'
>

export type TextWeight = keyof typeof fontWeight

const toneStyles = uiStyleSheet(({ colors }) => ({
  foreground: { color: colors.foreground },
  mutedForeground: { color: colors.mutedForeground },
  faintForeground: { color: colors.faintForeground },
  brandText: { color: colors.brandText },
  successText: { color: colors.successText },
  warningText: { color: colors.warningText },
  dangerText: { color: colors.dangerText },
  infoText: { color: colors.infoText },
  primaryForeground: { color: colors.primaryForeground },
  brandForeground: { color: colors.brandForeground },
  warningForeground: { color: colors.warningForeground }
}))

const weightStyles = StyleSheet.create({
  regular: { fontWeight: fontWeight.regular },
  medium: { fontWeight: fontWeight.medium },
  semibold: { fontWeight: fontWeight.semibold },
  bold: { fontWeight: fontWeight.bold }
})

// Dynamic Type stays on: the ramp is the variant's and font scaling can't be turned off.
export type TextProps = Omit<
  ComponentPropsWithRef<typeof NativeText>,
  'dynamicTypeRamp' | 'allowFontScaling'
> & {
  variant?: TextVariant
  tone?: TextTone
  // Overrides the variant's weight, e.g. caption at medium for badges.
  weight?: TextWeight
}

// Inside another Text, only the props actually passed apply; the rest inherit from the outer one.
export function Text({ variant, tone, weight, style, ...rest }: TextProps): React.JSX.Element {
  const nested = useContext(TextAncestorContext)
  const tones = useUiStyles(toneStyles)
  const ownVariant = variant ?? (nested ? undefined : 'body')
  const ownTone = tone ?? (nested ? undefined : 'foreground')
  return (
    <NativeText
      {...rest}
      dynamicTypeRamp={ownVariant === undefined ? undefined : dynamicTypeRamp[ownVariant]}
      style={[
        ownVariant === undefined ? null : textVariants[ownVariant],
        weight === undefined ? null : weightStyles[weight],
        ownTone === undefined ? null : tones[ownTone],
        style
      ]}
    />
  )
}
