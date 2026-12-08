import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { Check, ChevronLeft, ChevronRight, MessageSquare, Plus, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { canMarkMobileDiffReviewItemViewed } from './MobileDiffReviewFileSummary'
import type { LineRange } from './MobileDiffReviewLines'
import { View } from '../../../ui/primitives'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'

// Paper's bottom toolbar over the diff: top hairline, 8 above the row and 8 above the home indicator.
function Toolbar({ bottomInset, children }: { bottomInset: number; children: ReactNode }) {
  return (
    <View
      className="absolute right-0 bottom-0 left-0 bg-background px-4 pt-2"
      style={{ paddingBottom: bottomInset + 8 }}
    >
      <View
        pointerEvents="none"
        className="absolute top-0 right-0 left-0 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
      <View className="flex-row items-center gap-2">{children}</View>
    </View>
  )
}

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
  const insets = useSafeAreaInsets()
  // A conflicted or submodule-only change can't be staged here, so it just moves on.
  const stages = item.scope === 'unstaged' && item.canStage
  const busy = busyAction !== null
  const primary = stages
    ? {
        icon: Plus,
        label: t('components.diffReviewFooter.stageNext', 'Stage · next file'),
        disabled: busy,
        onPress: onStageAndOpenNext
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
          onPress: onMarkViewed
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
      <Toolbar bottomInset={insets.bottom}>
        <IconButton
          icon={X}
          variant="tonal"
          onPress={onClearSelection}
          accessibilityLabel={t('components.diffReviewFooter.clearSelection', 'Clear selection')}
        />
        <Button
          label={label}
          icon={MessageSquare}
          size="lg"
          className="flex-1"
          onPress={() => onComment(selection)}
        />
      </Toolbar>
    )
  }
  return (
    <Toolbar bottomInset={insets.bottom}>
      <IconButton
        icon={ChevronLeft}
        variant="tonal"
        onPress={() => onMoveFile('previous')}
        accessibilityLabel={t('components.diffReviewFooter.previousFile', 'Previous file')}
      />
      <Button
        label={primary.label}
        icon={primary.icon}
        size="lg"
        className="flex-1"
        // Staging spins in place; any other busy action only holds the button still.
        loading={busy && stages}
        disabled={primary.disabled && !(busy && stages)}
        onPress={primary.onPress}
      />
      <IconButton
        icon={ChevronRight}
        variant="tonal"
        onPress={() => onMoveFile('next')}
        accessibilityLabel={t('components.diffReviewFooter.nextFileButton', 'Next file')}
      />
    </Toolbar>
  )
}
