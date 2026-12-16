import type { AppState } from '@/store/types'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { CreateWebRuntimeSessionBrowserTabArgs } from './web-runtime-browser-creation-context'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { serverLayoutApplyFor } from '../../workspace-layout/server/server-layout-apply'
import { callLayoutApply } from '../../workspace-layout/commands/layout-apply-call'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'

type BrowserClientTargetGroup = Pick<
  CreateWebRuntimeSessionBrowserTabArgs,
  'targetGroupId' | 'clientTargetGroupId' | 'clientTargetGroupCreated'
>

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
    const groupId = createNonSecureContextUuid()
    const route = serverLayoutApplyFor(environmentId, workspaceId, {
      type: 'createEmptyGroup',
      groupId,
      split: { besideGroupId: sourceGroupId, direction: splitDirection }
    })
    if (!route) {
      // Older layout owners cannot hold empty groups. Open in the existing source group.
      return { targetGroupId: sourceGroupId, clientTargetGroupId: sourceGroupId }
    }
    const target = route.viaDesktopMain
      ? { kind: 'local' as const }
      : { kind: 'environment' as const, environmentId: route.route.environmentId }
    const reply = await new Promise<LayoutApplyReply | null>((resolve) =>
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
    if (!reply?.ok) {
      throw new Error('The browser split could not be created.')
    }
    return { targetGroupId: groupId, clientTargetGroupId: groupId, clientTargetGroupCreated: true }
  }
  return {
    targetGroupId: request.targetGroupId,
    // Client placement survives older hosts publishing a page before the create response.
    ...(request.targetGroupId ? { clientTargetGroupId: request.targetGroupId } : {})
  }
}
