import { filterWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { ownerOfGroup } from '../../../shared/window-ownership/window-group-claims'
import type { CommandOf } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type {
  PanelTransfer,
  PanelTransferMove
} from '../../../shared/workspace-layout/workspace-layout-tab-placement'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  claimedGroupsOf,
  joinable,
  moveSteps,
  ownerOfWorkspace,
  runCommit,
  type CommitExtra,
  type Committed,
  type GroupTransferContext,
  type HeldInput
} from './window-group-commit'
import { groupOfTab, ownerOfTab, ownershipLevelsOf } from './window-group-ownership'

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

export function returnToOrigin(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  layout: WorkspaceLayout,
  claim: GroupWindowClaim,
  moving: readonly string[]
): CommandOf<'moveTabs'> | undefined {
  const { returnTo } = claim
  const origin = returnTo && layout.groups.find((group) => group.id === returnTo.groupId)
  if (
    !origin ||
    ownerOfGroup(ownershipLevelsOf(ctx.state), ws, origin.id) !== ownerOfWorkspace(ctx.state, ws)
  ) {
    return undefined
  }
  const before = returnTo.beforeTabId && origin.tabOrder.includes(returnTo.beforeTabId)
  const at = before ? origin.tabOrder.indexOf(returnTo.beforeTabId!) : origin.tabOrder.length
  const moves = moveSteps(moving, at === 0 ? null : origin.tabOrder[at - 1])
  return { type: 'moveTabs', workspace: claim.workspaceKey, toGroupId: origin.id, moves }
}

export function returnWithPanelFolds(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  layout: WorkspaceLayout,
  byGroup: ReadonlyMap<string, string[]>,
  folds: PanelTransfer['folds'],
  held: HeldInput,
  reason: TransferReason,
  extra: CommitExtra
): Promise<Committed> {
  const release: WorkspaceLayout['groups'] = []
  const moves: PanelTransferMove[] = []
  for (const [groupId, moving] of byGroup) {
    const group = layout.groups.find((entry) => entry.id === groupId)
    const holder = ctx.state.appliedGroups.get(ws)?.get(groupId)
    const claims = holder ? claimedGroupsOf(ctx.state, holder) : []
    const claim = claims.find((entry) => entry.groupId === groupId)
    if (!claim || !group) {
      return Promise.resolve({ ok: false, code: 'commit_failed' })
    }
    const tabOrder = group.tabOrder.filter((id) => !folds.some((fold) => fold.tabId === id))
    const whole = tabOrder.every((id) => moving.includes(id))
    const origin = returnToOrigin(ctx, ws, layout, claim, whole ? tabOrder : moving)
    if (
      whole &&
      (claims.length > 1 ||
        !origin ||
        joinable(layout, origin.toGroupId, tabOrder).length !== tabOrder.length)
    ) {
      release.push({ id: groupId, tabOrder })
    } else {
      moves.push(origin ?? { besideGroupId: groupId, moves: moveSteps(moving) })
    }
  }
  return commitPanelTransfer(
    ctx,
    ws,
    layout.worktreeId,
    ownerOfWorkspace(ctx.state, ws),
    { folds, moves },
    release,
    (windows) =>
      filterWindowClaims(
        windows,
        (claim) =>
          claim.kind === 'group' &&
          workspaceIdentityOf(claim.hostId, claim.workspaceKey) === ws &&
          release.some((group) => group.id === claim.groupId)
      ),
    held,
    reason,
    extra
  )
}

/** A veto must leave both the layout and every claim untouched, including non-panel tabs. */
export async function commitPanelTransfer(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  workspace: string,
  receiver: string,
  transfer: PanelTransfer,
  changingGroups: WorkspaceLayout['groups'],
  mutate: Parameters<typeof runCommit>[3],
  held: HeldInput,
  reason: TransferReason,
  extra: CommitExtra = {}
): Promise<Committed> {
  const [first, ...rest] = transfer.folds
  if (!first) {
    return { ok: false, code: 'commit_failed' }
  }
  return runCommit(
    ctx,
    ws,
    {
      type: 'closeTabs',
      workspace,
      tabIds: [first.tabId, ...rest.map((fold) => fold.tabId)],
      panelTransfer: transfer
    },
    mutate,
    held,
    reason,
    {
      ...extra,
      liveTarget: receiver,
      beforeCommit: () => {
        const layout = ctx.state.readWorkspace(ws)
        if (!layout || extra.beforeCommit?.() === false) {
          return false
        }
        const levels = ownershipLevelsOf(ctx.state)
        if (
          transfer.moves.some(
            (move) => 'toGroupId' in move && ownerOfGroup(levels, ws, move.toGroupId) !== receiver
          )
        ) {
          return false
        }
        // Claims are applied after this veto, so account for whole groups moving with the tabs.
        for (const group of changingGroups) {
          const written = layout.groups.find((entry) => entry.id === group.id)
          if (
            !written ||
            written.tabOrder.length !== group.tabOrder.length ||
            written.tabOrder.some((id, index) => id !== group.tabOrder[index])
          ) {
            return false
          }
        }
        return transfer.folds.every(
          ({ keepId, key }) =>
            layout.tabs.some(
              (tab) => tab.id === keepId && tab.kind === 'plugin-panel' && tab.entityId === key
            ) &&
            (changingGroups.some((group) => group.id === groupOfTab(layout, keepId)) ||
              ownerOfTab(ctx.state, () => layout, ws, keepId) === receiver)
        )
      }
    }
  )
}
