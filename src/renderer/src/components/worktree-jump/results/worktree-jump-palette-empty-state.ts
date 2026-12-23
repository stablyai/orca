import { getPaletteFilterSelectionCount } from '@/components/cmd-j/palette-filter'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { joinSentences } from '../../../../../shared/text/sentence-joining'

export function getWorktreeJumpPaletteResultCount(
  controller: WorktreeJumpPaletteController
): number {
  return controller.hasQuery
    ? controller.worktreeItems.length +
        controller.projectTargetItems.length +
        controller.middleItems.length +
        controller.openTabItems.length +
        controller.taskItems.length +
        controller.extraSections.reduce((count, section) => count + section.items.length, 0)
    : controller.selectableItems.length
}

export function getWorktreeJumpPaletteEmptyState(
  controller: WorktreeJumpPaletteController,
  t: Translate = translate
): {
  title: string
  subtitle: string
} {
  if (controller.filterActive) {
    return {
      title: t('worktreeJumpPalette.filter.emptyTitle', 'No results match the active filter'),
      subtitle: t(
        'worktreeJumpPalette.filter.emptySubtitle',
        'Clear the filter above, or widen it to more hosts and projects.'
      )
    }
  }
  if (
    (controller.hasAnySearchableWorktrees ||
      controller.hasAnyProjectSearchCandidates ||
      controller.hasAnyMiddleResults ||
      controller.hasAnyOpenTabs) &&
    controller.hasQuery
  ) {
    return {
      title: t('worktreeJumpPalette.noMatches', 'No matches'),
      subtitle: ''
    }
  }
  if (!controller.hasQuery && controller.hasAnyWorktrees && !controller.hasAnyOpenTabs) {
    return {
      title: t('auto.components.WorktreeJumpPalette.f60f8730be', 'No other worktrees to switch to'),
      subtitle: t(
        'auto.components.WorktreeJumpPalette.b781ae05e3',
        'Type to search worktrees, settings, tabs, and actions.'
      )
    }
  }
  return {
    title: t(
      'auto.components.WorktreeJumpPalette.1628fd7dfa',
      'No active worktrees, settings, actions, or open tabs'
    ),
    subtitle: t(
      'auto.components.WorktreeJumpPalette.f7fda8d562',
      'Create a worktree or open a tab in Orca to get started.'
    )
  }
}

/** The sr-only announcement once results are ready. */
export function getWorktreeJumpPaletteLiveStatus(
  controller: WorktreeJumpPaletteController,
  resultCount: number,
  awaitingTaskResults: boolean,
  t: Translate = translate
): string {
  const { scoped } = controller.botScope
  return joinSentences([
    scoped
      ? t('bots.palette.scopedStatus', 'Showing only bots. {{count}} results found.', {
          count: controller.selectableItems.filter((item) => item.type === 'extra').length,
          defaultValue_one: 'Showing only bots. {{count}} result found.'
        })
      : '',
    !scoped && controller.filterActive
      ? t('worktreeJumpPalette.filter.ariaActiveCount', 'Filter: {{count}} active.', {
          count: getPaletteFilterSelectionCount(controller.filter),
          defaultValue_one: 'Filter: {{count}} active.'
        })
      : '',
    // The task status row announces the search while results may still come.
    scoped || awaitingTaskResults
      ? ''
      : controller.deferredQuery.trim()
        ? t('auto.components.WorktreeJumpPalette.resultsFound', '{{count}} results found.', {
            count: resultCount,
            defaultValue_one: '{{count}} result found.'
          })
        : t('auto.components.WorktreeJumpPalette.itemsAvailable', '{{count}} items available.', {
            count: resultCount,
            defaultValue_one: '{{count}} item available.'
          }),
    controller.showCreateAction
      ? t(
          'auto.components.WorktreeJumpPalette.createActionAvailable',
          'Create worktree action available.'
        )
      : ''
  ])
}
