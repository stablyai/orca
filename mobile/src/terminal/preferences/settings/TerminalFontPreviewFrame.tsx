import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { DEFAULT_TERMINAL_THEME } from '../../terminal-webview-html/theme'

/** The dark terminal box around the sample, with how many columns fit under it. */
export function TerminalFontPreviewFrame(props: {
  /** One character's width; null until measured. */
  cellWidth: number | null
  columnsWidth: number
  height: number
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { cellWidth, columnsWidth } = props
  const columns = cellWidth && columnsWidth > 0 ? Math.floor(columnsWidth / cellWidth) : null
  const columnsLabel =
    columns === null
      ? ' '
      : columns === 1
        ? t('app.terminalSettings.previewColumns_one', '{{count}} column', { count: columns })
        : t('app.terminalSettings.previewColumns_other', '{{count}} columns', { count: columns })
  return (
    <View
      style={styles.frame}
      accessible
      accessibilityLabel={t('app.terminalSettings.previewLabel', 'Terminal preview')}
      accessibilityValue={columns === null ? undefined : { text: columnsLabel }}
    >
      {/* Touches pass through, so dragging over the preview scrolls the screen. */}
      <View style={[styles.sample, { height: props.height }]}>{props.children}</View>
      <Text style={styles.columns}>{columnsLabel}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  frame: {
    borderRadius: radii.surface,
    overflow: 'hidden',
    backgroundColor: DEFAULT_TERMINAL_THEME.background
  },
  sample: { overflow: 'hidden', pointerEvents: 'none' },
  // The frame is always the dark terminal, in either app theme.
  columns: {
    alignSelf: 'flex-end',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    fontSize: 11,
    color: DEFAULT_TERMINAL_THEME.white,
    opacity: 0.7
  }
}))
