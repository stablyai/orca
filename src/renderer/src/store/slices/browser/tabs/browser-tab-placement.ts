import type { AppStoreGet } from '../../../types'
import { resolveAutoPlacementGroupId } from '../../tabs/lone-pane-split-source'
import type { CreateBrowserTabOptions } from '../browser-slice-contract'

/** Chooses the pane before main is asked: main draws the tab, so createUnifiedTab's placement never runs. */
export function withBrowserTabPlacement(
  get: AppStoreGet,
  worktreeId: string,
  options: CreateBrowserTabOptions | undefined
): CreateBrowserTabOptions {
  const groupId =
    options?.placementFixed || options?.afterTabId || options?.split
      ? null
      : resolveAutoPlacementGroupId(get(), worktreeId, options?.targetGroupId, 'browser')
  return { ...options, ...(groupId ? { targetGroupId: groupId } : {}), placementFixed: true }
}
