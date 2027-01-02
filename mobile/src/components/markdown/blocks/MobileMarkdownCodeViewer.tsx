import { useMemo } from 'react'
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import type { MobileSyntaxSegment } from '../../../files/session-documents/mobile-file-syntax'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { pressedStyle, spacing, type, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileSyntaxSegments } from '../../code-presentation/MobileSyntaxSegments'
import {
  MobileSourceCopyButton,
  paddedIconButton
} from '../../code-presentation/MobileSourceCopyButton'
import { scaledMarkdownText } from '../mobile-markdown-styles'

export type MobileMarkdownCodeViewerContent = {
  code: string
  label: string
  segments: readonly MobileSyntaxSegment[] | null
  codeText: { fontSize: number; lineHeight: number }
  textScale: number
}

export function MobileMarkdownCodeViewer({
  code,
  label,
  segments,
  codeText,
  textScale,
  onClose
}: MobileMarkdownCodeViewerContent & { onClose: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const lineNumbers = useMemo(
    () =>
      code
        .split(/\r\n|\r|\n/)
        .map((_, index) => String(index + 1))
        .join('\n'),
    [code]
  )
  const metrics = [codeText, scaledMarkdownText(codeText, textScale)]
  useBackClaim(() => {
    onClose()
    return true
  })
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      accessibilityLabel={label}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title} numberOfLines={1}>
            {label}
          </Text>
          <MobileSourceCopyButton
            text={code}
            padded
            accessibilityLabel={t('components.markdownBlocks.copyCode', 'Copy code')}
          />
          <Pressable
            style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            onPress={onClose}
          >
            <X size={20} strokeWidth={2} color={colors.textSecondary} />
          </Pressable>
        </View>
        <ScrollView style={styles.body} contentInsetAdjustmentBehavior="never">
          <ScrollView horizontal nestedScrollEnabled contentContainerStyle={styles.codeRow}>
            <Text
              style={[styles.gutter, metrics]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              aria-hidden
            >
              {lineNumbers}
            </Text>
            <Text style={[styles.code, metrics]} selectable>
              {segments ? <MobileSyntaxSegments segments={segments} /> : code}
            </Text>
          </ScrollView>
        </ScrollView>
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  title: { ...type.navTitle, flex: 1, color: colors.textPrimary },
  body: { flex: 1 },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: spacing.lg,
    gap: spacing.lg
  },
  code: {
    ...(Platform.OS === 'web' ? { whiteSpace: 'pre' as const } : {}),
    fontFamily: typography.monoFamily,
    color: colors.textPrimary,
    includeFontPadding: false
  },
  gutter: {
    ...(Platform.OS === 'web' ? { whiteSpace: 'pre' as const } : {}),
    fontFamily: typography.monoFamily,
    color: colors.textMuted,
    textAlign: 'right',
    includeFontPadding: false
  }
}))
