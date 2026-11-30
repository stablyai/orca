import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Code, Eye } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, typography, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

export type MobilePreviewMode = 'preview' | 'source'

type Props = {
  mode: MobilePreviewMode
  onModeChange: (mode: MobilePreviewMode) => void
  previewLabel: string
  sourceLabel: string
  action?: ReactNode
}

export function MobilePreviewSourceTabs({
  mode,
  onModeChange,
  previewLabel,
  sourceLabel,
  action
}: Props) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    // Expose selected tab to assistive readers; active styling alone is silent.
    <View style={styles.toolbar} accessibilityRole="tablist">
      <Pressable
        style={({ pressed }) => [
          styles.toggle,
          mode === 'preview' && styles.toggleActive,
          pressed && pressedStyle
        ]}
        onPress={() => onModeChange('preview')}
        accessibilityRole="tab"
        // Set both native accessibilityState and web aria-selected: RN Web drops former without emitting latter.
        accessibilityState={{ selected: mode === 'preview' }}
        aria-selected={mode === 'preview'}
        accessibilityLabel={previewLabel}
      >
        <Eye size={13} color={colors.textSecondary} strokeWidth={2.2} />
        <Text style={styles.toggleText}>{t('components.htmlPreview.preview', 'Preview')}</Text>
      </Pressable>
      <Pressable
        style={({ pressed }) => [
          styles.toggle,
          mode === 'source' && styles.toggleActive,
          pressed && pressedStyle
        ]}
        onPress={() => onModeChange('source')}
        accessibilityRole="tab"
        accessibilityState={{ selected: mode === 'source' }}
        aria-selected={mode === 'source'}
        accessibilityLabel={sourceLabel}
      >
        <Code size={13} color={colors.textSecondary} strokeWidth={2.2} />
        <Text style={styles.toggleText}>{t('components.htmlPreview.source', 'Source')}</Text>
      </Pressable>
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  toolbar: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  action: { marginLeft: 'auto', justifyContent: 'center' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised
  },
  toggleActive: {
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  toggleText: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
