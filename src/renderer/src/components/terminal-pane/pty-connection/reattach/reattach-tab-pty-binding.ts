import { useAppStore } from '@/store/index'
import { shouldIgnoreStalePanePtyLayoutBinding } from './pane-pty-layout-binding'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type ReattachTabPtySession = Pick<ConnectPanePtySession, 'deps' | 'pane'> & {
  syncPanePtyLayoutBinding: ConnectPanePtySession['syncPanePtyLayoutBinding']
}

export function commitReattachTabPtyId(
  session: ReattachTabPtySession,
  ptyId: string,
  staleSessionId?: string | null
): void {
  const state = useAppStore.getState()
  const currentTabPtyId = Object.values(state.tabsByWorktree)
    .flat()
    .find((tab) => tab.id === session.deps.tabId)?.ptyId
  const existingLeafPtyId =
    state.terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[session.pane.leafId]
  // Only replace tab-level PTY identity when it belongs to this leaf; split spawn cannot rewrite its unrelated source sibling.
  const inferredReplacementPtyId =
    currentTabPtyId &&
    shouldIgnoreStalePanePtyLayoutBinding({
      existingPtyId: existingLeafPtyId,
      nextPtyId: ptyId,
      tabPtyId: currentTabPtyId
    })
      ? existingLeafPtyId
      : undefined
  const replacementPtyId =
    staleSessionId && staleSessionId !== ptyId ? staleSessionId : inferredReplacementPtyId
  if (replacementPtyId) {
    session.deps.updateTabPtyId(session.deps.tabId, ptyId, replacementPtyId)
  } else {
    session.deps.updateTabPtyId(session.deps.tabId, ptyId)
  }
  // Keep layout sync after the identity commit; replacement paths are atomic.
  session.syncPanePtyLayoutBinding(ptyId)
}
