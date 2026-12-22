import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { appStoreActions } from '@/store/actions'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import type { WorktreeGroupBy } from '../../../../shared/sidebar-list/row-types'

const GROUP_BY_SHORTCUTS: readonly (readonly [KeybindingActionId, WorktreeGroupBy])[] = [
  ['sidebar.groupBy.none', 'none'],
  ['sidebar.groupBy.status', 'workspace-status'],
  ['sidebar.groupBy.pr', 'pr-status'],
  ['sidebar.groupBy.project', 'repo']
]

export const SIDEBAR_GROUP_BY_ACTIONS: readonly KeybindingActionId[] = GROUP_BY_SHORTCUTS.map(
  ([actionId]) => actionId
)

export function createSidebarGroupByHandlers(
  input: { consume: () => void } | undefined,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): [KeybindingActionId, () => boolean][] {
  return GROUP_BY_SHORTCUTS.map(([actionId, groupBy]) => [
    actionId,
    () => {
      // A chord replayed from a browser page has no target, so look for a recorder in the document.
      if (isModalBackdropShown() || document.querySelector('[data-shortcut-recorder-active]')) {
        return false
      }
      // Monaco and terminal panes ignore defaultPrevented and would act on the chord too.
      input?.consume()
      return claim(actionId, () => appStoreActions.setGroupBy(groupBy))
    }
  ])
}
