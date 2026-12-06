import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import {
  Info,
  Lightbulb,
  MessageSquareWarning,
  OctagonAlert,
  TriangleAlert
} from 'lucide-react-native'
import type { GitHubCalloutKind } from '../../../../../src/shared/github/markdown/github-callouts'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MarkdownStyles } from '../mobile-markdown-styles'
import { ICON_STROKE } from '../../../ui/icon'
import type { UiColors } from '../../../ui/theme/tokens'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobilePalette } from '../../../theme/mobile-theme'

// Desktop's markdown-github-callout.tsx in the phone's tokens.
const CALLOUTS: Record<
  GitHubCalloutKind,
  {
    color: (colors: UiColors, domain: MobilePalette) => string
    label: (t: Translate) => string
  }
> = {
  note: {
    color: (colors) => colors.infoText,
    label: (t) => t('components.markdownCallout.note', 'Note')
  },
  tip: {
    color: (colors) => colors.successText,
    label: (t) => t('components.markdownCallout.tip', 'Tip')
  },
  important: {
    // Paper has no purple role; GitHub's Important keeps its domain purple.
    color: (_colors, domain) => domain.statusPurple,
    label: (t) => t('components.markdownCallout.important', 'Important')
  },
  warning: {
    color: (colors) => colors.warningText,
    label: (t) => t('components.markdownCallout.warning', 'Warning')
  },
  caution: {
    color: (colors) => colors.dangerText,
    label: (t) => t('components.markdownCallout.caution', 'Caution')
  }
}

function CalloutIcon({
  kind,
  color,
  size
}: {
  kind: GitHubCalloutKind
  color: string
  size: number
}) {
  const icon = { size, color, strokeWidth: ICON_STROKE }
  switch (kind) {
    case 'note':
      return <Info {...icon} />
    case 'tip':
      return <Lightbulb {...icon} />
    case 'important':
      return <MessageSquareWarning {...icon} />
    case 'warning':
      return <TriangleAlert {...icon} />
    case 'caution':
      return <OctagonAlert {...icon} />
  }
}

/** A GitHub alert (`> [!NOTE]`): its kind's colour, icon and title over ordinary body text. */
export function MobileMarkdownCallout({
  kind,
  styles,
  textScale,
  children
}: {
  kind: GitHubCalloutKind
  /** The ramp's styles, for the title's size and the mark's. */
  styles: MarkdownStyles
  textScale: number
  children: ReactNode
}) {
  const colors = useUiColors()
  const domain = useMobileColors()
  const t = useMobileTranslation()
  const callout = CALLOUTS[kind]
  const color = callout.color(colors, domain)
  return (
    <View style={[styles.callout, { borderLeftColor: color }]}>
      <View style={styles.calloutTitle}>
        <CalloutIcon kind={kind} color={color} size={styles.markerIcon.width * textScale} />
        <Text
          style={[
            styles.calloutTitleText,
            { color: color, fontSize: styles.calloutTitleText.fontSize * textScale }
          ]}
        >
          {callout.label(t)}
        </Text>
      </View>
      {children}
    </View>
  )
}
