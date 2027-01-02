import { toast } from 'sonner'
import {
  canMoveNativeChatPaneDraft,
  trackPaneDraftMove
} from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import {
  LOCAL_LAYOUT_FRAME_WAIT_TIMEOUT_MS,
  REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'

const movingLeaves = new Set<string>()

export function isPaneTabMovePending(leafId: string): boolean {
  return movingLeaves.has(leafId)
}

/** Both kinds of tab drop must wait for the previous transfer of the same pane to settle. */
export function holdPaneTabMove(
  state: Pick<AppState, 'terminalLayoutsByTabId'>,
  worktreeId: string,
  tabId: string,
  leafId: string,
  livePtyId: string | null | undefined
): ((outcome?: 'unconfirmed') => void) | null {
  if (movingLeaves.has(leafId)) {
    return null
  }
  const paneKey = makePaneKey(tabId, leafId)
  const layout = state.terminalLayoutsByTabId[tabId]
  if (!canMoveNativeChatPaneDraft(paneKey, layout?.chatLeafId === leafId)) {
    toast.error(
      translate(
        'terminal.paneMove.draftsUnavailable',
        'This pane can only move once Orca has loaded saved chat drafts.'
      )
    )
    return null
  }
  movingLeaves.add(leafId)
  const host = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find(
      (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
    )?.executionHostId
  const done = trackPaneDraftMove(
    paneKey,
    worktreeId,
    livePtyId ?? layout?.ptyIdsByLeafId?.[leafId],
    host
  )
  return (outcome) => {
    movingLeaves.delete(leafId)
    done?.(outcome)
  }
}

export function reportUnconfirmedPaneMove(): void {
  toast.warning(
    translate(
      'terminal.paneMove.unconfirmed',
      "Orca couldn't confirm the pane move. Check your tabs before trying again."
    )
  )
}

/** A dropped reply can precede the committed frame. Wait for the exact binding without replaying the move. */
export function waitForMovedPane(args: {
  worktreeId: string
  sourceTabId: string
  targetTabId?: string
  leafId: string
  ptyId: string | null
}): Promise<TerminalTab | null> {
  const { worktreeId, sourceTabId, targetTabId, leafId, ptyId } = args
  if (!ptyId) {
    return Promise.resolve(null)
  }
  const find = () => {
    const state = useAppStore.getState()
    return state.tabsByWorktree[worktreeId]?.find(
      ({ id }) =>
        id !== sourceTabId &&
        (!targetTabId || id === targetTabId) &&
        state.terminalLayoutsByTabId[id]?.ptyIdsByLeafId?.[leafId] === ptyId
    )
  }
  const arrived = find()
  if (arrived) {
    return Promise.resolve(arrived)
  }
  const remote = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)
  return new Promise((resolve) => {
    const finish = (tab: TerminalTab | null) => {
      unsubscribe()
      clearTimeout(timer)
      resolve(tab)
    }
    const unsubscribe = subscribeAppStoreKeys(['tabsByWorktree', 'terminalLayoutsByTabId'], () => {
      const tab = find()
      if (tab) {
        finish(tab)
      }
    })
    const timer = setTimeout(
      () => finish(find() ?? null),
      remote ? REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS : LOCAL_LAYOUT_FRAME_WAIT_TIMEOUT_MS
    )
  })
}
