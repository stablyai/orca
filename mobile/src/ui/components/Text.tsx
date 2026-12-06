import type { ComponentProps } from 'react'
import { cn, Text as CssText } from '../primitives'

// The seven HIG text styles plus mono, at the default (Large) Dynamic Type size. iOS grows each on
// Apple's own curve through dynamicTypeRamp. Hierarchy comes from size and weight, not colour.
export type TextVariant =
  | 'caption'
  | 'footnote'
  | 'subhead'
  | 'body'
  | 'headline'
  | 'title'
  | 'display'
  | 'mono'

export type TextTone =
  | 'foreground'
  | 'muted'
  | 'faint'
  | 'brand'
  | 'danger'
  | 'success'
  | 'warning'
  | 'info'
  | 'onPrimary'
  | 'onBrand'
  | 'inherit'

export type TextWeight = 'regular' | 'medium' | 'semibold' | 'bold'

const VARIANT_CLASS: Record<TextVariant, string> = {
  caption: 'text-caption',
  footnote: 'text-footnote',
  subhead: 'text-subhead',
  body: 'text-body',
  headline: 'text-body font-semibold',
  title: 'text-title font-semibold',
  display: 'text-display font-bold',
  mono: 'text-footnote font-mono'
}

const RAMP: Record<TextVariant, NonNullable<ComponentProps<typeof CssText>['dynamicTypeRamp']>> = {
  caption: 'caption1',
  footnote: 'footnote',
  subhead: 'subheadline',
  body: 'body',
  headline: 'headline',
  title: 'title3',
  display: 'title1',
  mono: 'footnote'
}

const TONE_CLASS: Record<TextTone, string | undefined> = {
  foreground: 'text-foreground',
  muted: 'text-muted-foreground',
  faint: 'text-faint-foreground',
  brand: 'text-brand-text',
  danger: 'text-danger-text',
  success: 'text-success-text',
  warning: 'text-warning-text',
  info: 'text-info-text',
  onPrimary: 'text-primary-foreground',
  onBrand: 'text-brand-foreground',
  inherit: undefined
}

const WEIGHT_CLASS: Record<TextWeight, string> = {
  regular: 'font-regular',
  medium: 'font-medium',
  semibold: 'font-semibold',
  bold: 'font-bold'
}

export type TextProps = Omit<ComponentProps<typeof CssText>, 'dynamicTypeRamp'> & {
  variant?: TextVariant
  tone?: TextTone
  weight?: TextWeight
}

export function Text({
  variant = 'body',
  tone = 'foreground',
  weight,
  className,
  ...rest
}: TextProps) {
  return (
    <CssText
      dynamicTypeRamp={RAMP[variant]}
      className={cn(
        VARIANT_CLASS[variant],
        weight && WEIGHT_CLASS[weight],
        TONE_CLASS[tone],
        className
      )}
      {...rest}
    />
  )
}
