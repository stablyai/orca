import { useCallback, useLayoutEffect, useRef } from 'react'
import { Pressable, View } from 'react-native'
import { Check, ChevronLeft, ChevronRight, MessageSquare, Plus, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { canMarkMobileDiffReviewItemViewed } from './MobileDiffReviewFileSummary'
import type { LineRange } from '../diff-state/mobile-diff-line-changes'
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
  onComment: () => void
  onClearSelection: () => void
}

/** Rests a bar's buttons for as long as a double tap takes. */
function useTapRest() {
  const until = useRef(0)
  const rest = useCallback(() => {
    until.current = performance.now() + SECOND_TAP_MS
  }, [])
  const isResting = useCallback(() => performance.now() < until.current, [])
  return { rest, isResting }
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
  // Another button comes up under the finger with the next file, and when picked lines are let go or an agent
  // edits them away: a tap meant for the last one must not stage, mark or skip a file.
  const { rest, isResting } = useTapRest()
  const unlessResting = (press: () => void) => () => {
    if (!isResting()) {
      press()
    }
  }
  const once = (press: () => void) =>
    unlessResting(() => {
      rest()
      press()
    })
  const hasSelection = selection !== null
  useLayoutEffect(() => (hasSelection ? rest : undefined), [hasSelection, rest])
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
          onPress: once(() => onMoveFile('next'))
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
            <SheetPrimaryButton label={label} icon={MessageSquare} onPress={onComment} />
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
          onPress={unlessResting(() => onMoveFile('previous'))}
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
          onPress={unlessResting(() => onMoveFile('next'))}
          accessibilityRole="button"
          accessibilityLabel={t('components.diffReviewFooter.nextFileButton', 'Next file')}
        >
          <ChevronRight size={20} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      </View>
    </View>
  )
}
