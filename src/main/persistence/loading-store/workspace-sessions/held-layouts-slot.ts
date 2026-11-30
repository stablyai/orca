import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { loadedMainLayoutOwner } from '../../../layout-owner/main-layout-owner-slot'
import type { MainLayoutOwnerBundle } from '../../../layout-owner/main-layout-owner-bundle'

type HeldLayoutsHost = Parameters<MainLayoutOwnerBundle['forgetHeldLayouts']>[0]

export function forgetLoadedHeldLayouts(
  runtime: HeldLayoutsHost,
  predicate: (hostId: string) => boolean
): void {
  if (ORCA_LAYOUT_OWNER_IS_MAIN && runtime.heldLayouts.size > 0) {
    loadedMainLayoutOwner()?.forgetHeldLayouts(runtime, predicate)
  }
}

export function forgetLoadedHeldWorktrees(
  runtime: HeldLayoutsHost,
  hostId: Parameters<MainLayoutOwnerBundle['forgetHeldWorktrees']>[1],
  worktreeIds: readonly string[]
): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && runtime.heldLayouts.size > 0
    ? (loadedMainLayoutOwner()?.forgetHeldWorktrees(runtime, hostId, worktreeIds) ?? false)
    : false
}
