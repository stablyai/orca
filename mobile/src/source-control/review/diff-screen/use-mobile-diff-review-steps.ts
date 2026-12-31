import { useLayoutEffect } from 'react'
import { Check, ChevronRight, MessageSquare, Plus, type LucideIcon } from 'lucide-react-native'
import { useTapRest } from '../../../components/bottom-drawer/second-tap-guard'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { useMobileDiffReviewController } from '../use-mobile-diff-review-controller'
import { canMarkMobileDiffReviewItemViewed } from './MobileDiffReviewFileSummary'

type Step = { label: string; onPress: () => void }

export type MobileDiffReviewSteps = {
  place: { position: number; count: number }
  primary: Step & { icon: LucideIcon; disabled?: boolean }
  previous: Step
  next: Step
  /** Set while lines are picked, when `primary` comments on them. */
  clearSelection: Step | null
}

/** What moves the review on: the file's primary action, the files beside it, and what picked lines offer. */
export function useMobileDiffReviewSteps(
  controller: ReturnType<typeof useMobileDiffReviewController>
): MobileDiffReviewSteps | null {
  const t = useMobileTranslation()
  const { currentItem: item, lineSelection: selection, moveFile } = controller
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
  if (!item) {
    return null
  }
  // A conflicted or submodule-only change can't be staged here, so it just moves on.
  const stages = item.scope === 'unstaged' && item.canStage
  const primary = selection
    ? {
        icon: MessageSquare,
        label:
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
              ),
        onPress: controller.commentOnLines
      }
    : stages
      ? {
          icon: Plus,
          label: t('components.diffReviewFooter.stageNext', 'Stage · next file'),
          disabled: controller.busyAction !== null,
          onPress: once(controller.stageAndOpenNext)
        }
      : item.isReviewed || !canMarkMobileDiffReviewItemViewed(item)
        ? {
            icon: ChevronRight,
            label: t('components.diffReviewFooter.nextFile', 'Next file'),
            onPress: once(() => moveFile('next'))
          }
        : {
            icon: Check,
            label: t('components.diffReviewFooter.viewedNext', 'Viewed · next file'),
            onPress: once(() => void controller.markReviewed())
          }
  return {
    place: { position: controller.currentIndex + 1, count: controller.filteredQueue.length },
    primary,
    previous: {
      label: t('components.diffReviewFooter.previousFile', 'Previous file'),
      onPress: unlessResting(() => moveFile('previous'))
    },
    next: {
      label: t('components.diffReviewFooter.nextFileButton', 'Next file'),
      onPress: unlessResting(() => moveFile('next'))
    },
    clearSelection: selection && {
      label: t('components.diffReviewFooter.clearSelection', 'Clear selection'),
      onPress: () => controller.selectLines(null)
    }
  }
}
