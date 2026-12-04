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
