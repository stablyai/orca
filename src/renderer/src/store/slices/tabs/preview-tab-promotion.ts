// Main-owned and frame-drawn paired-server previews end in their layout frame; mirror-only paired layouts and host_not_owned twins promote in the window copy.

import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { AppState } from '../../types'
import { patchTab } from './tab-group-state'

type OwnerState = Parameters<typeof sendLayoutApply>[0]
type TabsState = Pick<AppState, 'unifiedTabsByWorktree'>
type SetTabs = (update: (state: TabsState) => Partial<TabsState>) => void

/** Ends a tab's preview in the window's own copy; main stores the flag only while it is true. */
function endPreviewHere(set: SetTabs, tabId: string): void {
  set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { isPreview: undefined }) ?? {})
}

/** Whether the window ends a preview in its own copy: only for paired-server workspaces not drawn by server layout frames. */
export function endsPreviewHere(state: OwnerState, worktreeId: string): boolean {
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  return environmentId !== null && serverLayoutApplyRoute(environmentId, worktreeId) === null
}

/** Tabs whose promotion main has yet to answer: a second ask (a pin after its keep) is dropped. */
const promoting = new Set<string>()

/** Asks main to promote the tabs it owns; the frame that answers clears their flag. */
export function promotePreviewTabsThroughLayoutOwner(
  state: OwnerState,
  set: SetTabs,
  tabs: readonly Pick<Tab, 'id' | 'worktreeId'>[]
): void {
  for (const tab of tabs) {
    const key = `${tab.worktreeId}\0${tab.id}`
    if (endsPreviewHere(state, tab.worktreeId) || promoting.has(key)) {
      continue
    }
    promoting.add(key)
    const done = (): void => {
      promoting.delete(key)
    }
    const endHere = (): void => {
      done()
      endPreviewHere(set, tab.id)
    }
    const sent = sendLayoutApply(
      state,
      tab.worktreeId,
      { type: 'promotePreviewTab', tabId: tab.id },
      {
        apply: done,
        asToday: endHere,
        refused: done
      }
    )
    if (!sent) {
      endHere()
    }
  }
}
