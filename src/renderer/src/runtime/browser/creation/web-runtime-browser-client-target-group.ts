import type { AppState } from '@/store/types'
import { useAppStore } from '../../../store/index'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { CreateWebRuntimeSessionBrowserTabArgs } from './web-runtime-browser-creation-context'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { serverLayoutApplyFor } from '../../workspace-layout/server/server-layout-apply'
import { callLayoutApply } from '../../workspace-layout/commands/layout-apply-call'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { BROWSER_TAB_CREATE_TARGET_GROUP_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../workspace-layout/commands/layout-apply-send'
import { resolveWebSessionVisibleTabId } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'

type BrowserClientTargetGroup = Pick<
  CreateWebRuntimeSessionBrowserTabArgs,
  | 'targetGroupId'
  | 'clientTargetGroupId'
  | 'clientTargetGroupCreated'
  | 'selectWorktree'
  | 'focusOnCreate'
>

/** Where the user is: workspace, group and tab; any navigation changes it. */
function foregroundOf(workspaceId: string): string {
  const state = useAppStore.getState()
  return `${state.activeWorktreeId}\0${resolveWebSessionVisibleTabId(state, workspaceId)}`
}

function hostHonorsTargetGroup(environmentId: string): boolean {
  const status = lastVerifiedRuntimeStatus(readRuntimeStatuses().get(environmentId))
  return status?.capabilities?.includes(BROWSER_TAB_CREATE_TARGET_GROUP_RUNTIME_CAPABILITY) === true
}

function applyOnLayoutOwner(
  environmentId: string,
  workspaceId: string,
  command: WindowLayoutCommand
): Promise<LayoutApplyReply | null> | null {
  const route = serverLayoutApplyFor(environmentId, workspaceId, command)
  if (!route) {
    return null
  }
  const target = route.viaDesktopMain
    ? { kind: 'local' as const }
    : { kind: 'environment' as const, environmentId: route.route.environmentId }
  return new Promise((resolve) =>
    callLayoutApply(
      target,
      workspaceId,
      route.command,
      resolve,
      undefined,
      undefined,
      route.route.environmentId
    )
  )
}

/** Whether `args` targets a group the layout owner minted for this open (not a client-only group). */
export function isOwnerCreatedBrowserTargetGroup(
  args: Pick<CreateWebRuntimeSessionBrowserTabArgs, 'targetGroupId' | 'clientTargetGroupCreated'>
): boolean {
  return Boolean(args.targetGroupId && args.clientTargetGroupCreated)
}

/** Closes an owner-minted group a failed open may have left; the owner keeps it once it holds a tab. */
export function discardOwnerBrowserTargetGroup(
  args: Pick<
    CreateWebRuntimeSessionBrowserTabArgs,
    'worktreeId' | 'targetGroupId' | 'clientTargetGroupCreated'
  >,
  environmentId: string
): void {
  if (isOwnerCreatedBrowserTargetGroup(args)) {
    void applyOnLayoutOwner(environmentId, args.worktreeId, {
      type: 'closeEmptyGroup',
      groupId: args.targetGroupId!
    })
  }
}

/** Wait for the layout owner to publish a new group before targeting it with browser.tabCreate. */
export async function resolveWebRuntimeBrowserClientTargetGroup(
  state: Pick<AppState, 'createEmptySplitGroup'>,
  request: { workspaceId: string; targetGroupId?: string; split?: TabSplitTarget },
  environmentId: string
): Promise<BrowserClientTargetGroup> {
  const { workspaceId, split } = request
  if (split && isWebRuntimeSessionActive(environmentId)) {
    const { sourceGroupId, splitDirection } = split
    if (!isFrameDrawnServerWorkspace(environmentId, workspaceId)) {
      const groupId = state.createEmptySplitGroup(workspaceId, sourceGroupId, splitDirection, {
        activate: false
      })
      return groupId ? { clientTargetGroupId: groupId, clientTargetGroupCreated: true } : {}
    }
    const sourceGroup = { targetGroupId: sourceGroupId, clientTargetGroupId: sourceGroupId }
    // Older layout owners cannot hold empty groups, and older hosts ignore targetGroupId: open in the source group.
    if (!hostHonorsTargetGroup(environmentId)) {
      return sourceGroup
    }
    const groupId = createNonSecureContextUuid()
    const foregroundBefore = foregroundOf(workspaceId)
    const pending = applyOnLayoutOwner(environmentId, workspaceId, {
      type: 'createEmptyGroup',
      groupId,
      split: { besideGroupId: sourceGroupId, direction: splitDirection }
    })
    if (!pending) {
      return sourceGroup
    }
    const reply = await pending
    const minted = {
      worktreeId: workspaceId,
      targetGroupId: groupId,
      clientTargetGroupId: groupId,
      clientTargetGroupCreated: true
    }
    if (!reply?.ok) {
      // A lost reply may follow an applied split; close it so no empty pane outlives the open.
      discardOwnerBrowserTargetGroup(minted, environmentId)
      throw new Error('The browser split could not be created.')
    }
    const { worktreeId: _worktreeId, ...target } = minted
    // The user navigated while the owner answered; don't pull them back or take focus.
    return foregroundOf(workspaceId) === foregroundBefore
      ? target
      : { ...target, selectWorktree: false, focusOnCreate: false }
  }
  return {
    targetGroupId: request.targetGroupId,
    // Client placement survives older hosts publishing a page before the create response.
    ...(request.targetGroupId ? { clientTargetGroupId: request.targetGroupId } : {})
  }
}
