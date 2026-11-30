import { newGroupSplitIn } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { emptySplitGroup, splitGroupEntries } from '../../../slices/tabs/tabs-group-actions'
import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import type { CommandOf } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../../types'
import type { CreateTabOptions } from './terminal-tab-draft'
import { terminalCreationFields } from './terminal-tab-create-through-layout-owner'

/** Build main's `createTerminalTab` split command without mutating the store; null if the split target is absent. */
export function buildSplitTerminalTabCreateCommand(
  state: AppState,
  worktreeId: string,
  split: TabSplitTarget,
  splitGroupId: string,
  draft: { tab: TerminalTab; initialLeafId: string },
  viewMode?: NonNullable<CreateTabOptions>['viewMode']
): (CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }) | null {
  const splitEntries = splitGroupEntries(
    state,
    worktreeId,
    split,
    emptySplitGroup(worktreeId, splitGroupId)
  )
  const groupSplit = newGroupSplitIn(
    state,
    worktreeId,
    splitEntries.groups,
    splitEntries.layout,
    splitGroupId,
    draft.tab.id
  )
  if (!groupSplit) {
    return null
  }
  return {
    type: 'createTerminalTab',
    workspace: worktreeId,
    tabId: draft.tab.id,
    leafId: draft.initialLeafId,
    groupId: splitGroupId,
    ...groupSplit,
    ...(viewMode ? { viewMode } : {}),
    ...(draft.tab.quickCommandLabel?.trim()
      ? { quickCommandLabel: draft.tab.quickCommandLabel.trim() }
      : {}),
    createdAt: draft.tab.createdAt,
    creation: terminalCreationFields(draft.tab)
  }
}
