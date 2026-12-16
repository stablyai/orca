import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  noClaimChange,
  runCommit,
  type CommitExtra,
  type Committed,
  type GroupTransferContext,
  type HeldInput
} from './window-group-commit'
import { ownerOfTab } from './window-group-ownership'

/** A panel can be open in both windows. Keep the receiver's live page when they rejoin. */
export function incomingPanelDuplicates(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  layout: WorkspaceLayout,
  tabIds: readonly string[],
  receiver: string
): { tabId: string; keepId: string; key: string }[] {
  const panels = layout.tabs.filter((tab) => tab.kind === 'plugin-panel')
  if (panels.length < 2) {
    return []
  }
  const shown = new Map<string, string>()
  const incoming = new Map<string, string>()
  for (const tab of panels) {
    if (ownerOfTab(ctx.state, () => layout, ws, tab.id) === receiver) {
      shown.set(tab.entityId, tab.id)
    } else {
      incoming.set(tab.id, tab.entityId)
    }
  }
  return tabIds.flatMap((tabId) => {
    const key = incoming.get(tabId)
    if (!key) {
      return []
    }
    const keepId = shown.get(key)
    if (keepId) {
      return [{ tabId, keepId, key }]
    }
    shown.set(key, tabId)
    return []
  })
}

/** Keep source pages alive through every fallible move, then fold all duplicates in one write. */
export async function finishPanelTransfer(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  workspace: string,
  receiver: string,
  folds: ReturnType<typeof incomingPanelDuplicates>,
  held: HeldInput,
  reason: TransferReason,
  extra: CommitExtra = {}
): Promise<Committed> {
  const [first, ...rest] = folds
  if (!first) {
    return { ok: true }
  }
  return runCommit(
    ctx,
    ws,
    {
      type: 'closeTabs',
      workspace,
      tabIds: [first.tabId, ...rest.map((fold) => fold.tabId)],
      panelFolds: folds
    },
    noClaimChange,
    held,
    reason,
    {
      ...extra,
      liveTarget: receiver,
      beforeCommit: () => {
        const layout = ctx.state.readWorkspace(ws)
        return (
          extra.beforeCommit?.() !== false &&
          !!layout &&
          folds.every(
            ({ keepId, key }) =>
              layout.tabs.some(
                (tab) => tab.id === keepId && tab.kind === 'plugin-panel' && tab.entityId === key
              ) && ownerOfTab(ctx.state, () => layout, ws, keepId) === receiver
          )
        )
      }
    }
  )
}
