import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type {
  LayoutApplyReply,
  LayoutCommand,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { tagUpstreamReplyFrameSeq } from '../terminal/surface/workspace-layout-stream-hydration'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'
import type { RemoteServerLayoutTransport } from './remote-server-layout-types'
import type { RemoteServerUpstreamSession } from './remote-server-upstream-session'

const APPLY_SEQ_WAIT_TIMEOUT_MS = 5_000

export type RemoteSplitRollback = {
  readonly workspace: string
  readonly toGroupId: string
  readonly tabId: string
  readonly desktopTabId: string
  readonly index: number
  readonly afterTabId: string | null
}

/** Capture pre-split coordinates in raw server tab order so unknown tab kinds never skew rollback. */
export function captureRemoteSplitRollback(
  cache: RemoteServerLayoutCache,
  workspaceKey: string,
  desktopCommand: GroupLayoutCommand,
  serverCommand: LayoutCommand
): RemoteSplitRollback | null {
  if (desktopCommand.type !== 'splitGroup' || serverCommand.type !== 'splitGroup') {
    return null
  }
  const rawLayout = cache.get(workspaceKey)
  const origin = rawLayout?.groups.find((group) => group.tabIds.includes(serverCommand.tabId))
  const index = origin?.tabIds.indexOf(serverCommand.tabId) ?? -1
  if (!origin || index < 0) {
    return null
  }
  return {
    workspace: serverCommand.workspace,
    toGroupId: origin.id,
    tabId: serverCommand.tabId,
    desktopTabId: desktopCommand.tabId,
    index,
    afterTabId: index > 0 ? origin.tabIds[index - 1]! : null
  }
}

export async function rollbackRemoteSplitGroup(
  environmentId: string,
  transport: RemoteServerLayoutTransport,
  rollback: RemoteSplitRollback | null,
  createdGroupId: string | undefined,
  currentLayout?: WorkspaceLayout
): Promise<void> {
  if (!rollback || !createdGroupId || createdGroupId === rollback.toGroupId) {
    return
  }
  // Skip rollback if another client already moved/closed the tab; waitForSeq-timeout lacks a wire source-group guard (follow-up).
  if (
    currentLayout &&
    !currentLayout.groups
      .find((group) => group.id === createdGroupId)
      ?.tabOrder.includes(rollback.desktopTabId)
  ) {
    return
  }
  try {
    await transport.applyLayout(
      environmentId,
      {
        type: 'moveTabs',
        workspace: rollback.workspace,
        toGroupId: rollback.toGroupId,
        moves: [{ tabId: rollback.tabId, index: rollback.index, afterTabId: rollback.afterTabId }]
      },
      { durable: true }
    )
  } catch {
    // Transport may already be closed; best-effort rollback must not throw.
  }
}

export async function executeRemoteOwnershipCommand(args: {
  readonly session: RemoteServerUpstreamSession
  readonly transport: RemoteServerLayoutTransport
  readonly ws: WorkspaceIdentity
  readonly command: GroupLayoutCommand
  readonly serverCommand: LayoutCommand
  readonly translateResult: (
    cache: RemoteServerLayoutCache,
    workspaceKey: string,
    result: LayoutCommandResult
  ) => LayoutCommandResult
  readonly commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean
}): Promise<LayoutApplyReply> {
  const { session, transport, ws, command, serverCommand, translateResult, commit } = args
  const workspaceKey = getWorktreeIdFromHostIdentity(ws)
  const splitRollback = captureRemoteSplitRollback(
    session.cache,
    workspaceKey,
    command,
    serverCommand
  )
  const releaseHold = session.fanout.holdWorkspace(workspaceKey)
  let holdReleased = false
  try {
    // Ownership commits persist desktop window claims after reply, so the server must save first.
    const reply = await transport.applyLayout(session.environmentId, serverCommand, {
      durable: true
    })
    if (!reply) {
      return { ok: false, code: 'group_set_changed' }
    }
    if (!reply.ok) {
      return reply
    }
    if (reply.frameSeq !== undefined) {
      const reached = await session.waitForSeq(reply.frameSeq, APPLY_SEQ_WAIT_TIMEOUT_MS)
      if (!reached) {
        await rollbackRemoteSplitGroup(
          session.environmentId,
          transport,
          splitRollback,
          reply.result.groupId
        )
        return { ok: false, code: 'group_set_changed' }
      }
    }
    const desktopResult = translateResult(session.cache, workspaceKey, reply.result)
    const updatedLayout = session.cache.desktopLayout(workspaceKey)?.layout
    if (commit(desktopResult, updatedLayout)) {
      holdReleased = true
      releaseHold(false)
      session.fanout.publishOwnerChange([ws])
      return tagUpstreamReplyFrameSeq({ ...reply, result: desktopResult })
    }
    await rollbackRemoteSplitGroup(
      session.environmentId,
      transport,
      splitRollback,
      reply.result.groupId,
      reply.frameSeq !== undefined ? updatedLayout : undefined
    )
    return { ok: false, code: 'group_set_changed' }
  } finally {
    if (!holdReleased) {
      releaseHold(true)
    }
  }
}
