import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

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
  _controller: WorktreeJumpPaletteController,
  t: Translate = translate
): {
  title: string
} {
  return {
    title: t('worktreeJumpPalette.noMatches', 'No matches')
  }
}
