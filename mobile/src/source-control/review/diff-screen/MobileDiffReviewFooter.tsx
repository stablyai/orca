import { useRef } from 'react'
import { Pressable, View } from 'react-native'
import { Check, ChevronLeft, ChevronRight, MessageSquare, Plus, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { canMarkMobileDiffReviewItemViewed } from './MobileDiffReviewFileSummary'
import type { LineRange } from './MobileDiffReviewLines'
import { useThemedStyles } from '../../../theme/themed-styles'
import { SECOND_TAP_MS } from '../../../components/motion/sheet-motion-values'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'

type Props = {
  busyAction: string | null
  item: MobileDiffReviewQueueItem
  onMarkViewed: () => void
  onStageAndOpenNext: () => void
  onMoveFile: (direction: 'next' | 'previous') => void
  /** Picked lines turn the bar into their one next step. */
  selection: LineRange | null
  onComment: (range: LineRange) => void
  onClearSelection: () => void
}

export function MobileDiffReviewFooter({
  busyAction,
  item,
  onMarkViewed,
  onStageAndOpenNext,
  onMoveFile,
  selection,
  onComment,
  onClearSelection
}: Props) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const insets = useSafeAreaInsets()
  // The next file comes up under the finger: a double tap's second half must not stage or mark it unseen.
  const restUntil = useRef(0)
  const once = (press: () => void) => () => {
    const now = performance.now()
    if (now >= restUntil.current) {
      restUntil.current = now + SECOND_TAP_MS
      press()
    }
  }
  // A conflicted or submodule-only change can't be staged here, so it just moves on.
  const stages = item.scope === 'unstaged' && item.canStage
  const primary = stages
    ? {
        icon: Plus,
        label: t('components.diffReviewFooter.stageNext', 'Stage · next file'),
        disabled: busyAction !== null,
        onPress: once(onStageAndOpenNext)
      }
    : item.isReviewed || !canMarkMobileDiffReviewItemViewed(item)
      ? {
          icon: ChevronRight,
          label: t('components.diffReviewFooter.nextFile', 'Next file'),
          disabled: false,
          onPress: () => onMoveFile('next')
        }
      : {
          icon: Check,
          label: t('components.diffReviewFooter.viewedNext', 'Viewed · next file'),
          disabled: false,
          onPress: once(onMarkViewed)
        }
  if (selection) {
    const label =
      selection.startLine === selection.line
        ? t('components.diffReviewFooter.commentOnLine', 'Comment on line {{line}}', {
            line: selection.line
          })
        : t(
            'components.diffReviewFooter.commentOnLines',
            'Comment on lines {{startLine}}–{{line}}',
            {
              startLine: selection.startLine,
              line: selection.line
            }
          )
    return (
      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.sm }]}>
        <View style={styles.footerRow}>
          <Pressable
            style={({ pressed }) => [styles.navButton, pressed && styles.buttonPressed]}
            onPress={onClearSelection}
            accessibilityRole="button"
            accessibilityLabel={t('components.diffReviewFooter.clearSelection', 'Clear selection')}
          >
            <X size={20} color={colors.textPrimary} strokeWidth={2.2} />
          </Pressable>
          <View style={styles.footerPrimary}>
            <SheetPrimaryButton
              label={label}
              icon={MessageSquare}
              onPress={() => onComment(selection)}
            />
          </View>
        </View>
      </View>
    )
  }
  return (
    <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.sm }]}>
      <View style={styles.footerRow}>
        <Pressable
          style={({ pressed }) => [styles.navButton, pressed && styles.buttonPressed]}
          onPress={() => onMoveFile('previous')}
          accessibilityRole="button"
          accessibilityLabel={t('components.diffReviewFooter.previousFile', 'Previous file')}
        >
          <ChevronLeft size={20} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
        <View style={styles.footerPrimary}>
          <SheetPrimaryButton
            label={primary.label}
            icon={primary.icon}
            disabled={primary.disabled}
            onPress={primary.onPress}
          />
        </View>
        <Pressable
          style={({ pressed }) => [styles.navButton, pressed && styles.buttonPressed]}
          onPress={() => onMoveFile('next')}
          accessibilityRole="button"
          accessibilityLabel={t('components.diffReviewFooter.nextFileButton', 'Next file')}
        >
          <ChevronRight size={20} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      </View>
    </View>
  )
}
