// Move chat, from Session History's row menu or an open chat's tab: the host that owns the chat files it under another project.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY,
  AGENT_SESSION_MOVE_RUNTIME_CAPABILITY,
  orcaChatMoveRefusalText,
  type OrcaChatMoveResult
} from '#shared/agent-session/chat-move/orca-chat-move'

export type OrcaChatMoveTarget = {
  /** The host that owns the chat's store. */
  hostId: ExecutionHostId
  sessionId: string
  /** The pairing that listed the chat (Session History's row). */
  pairingRevision?: number
}

/** False once a paired host's verified status lacks move, so its rows don't offer it. */
export function useOrcaChatMoveHostSupported(hostId: ExecutionHostId): boolean {
  const host = parseRoutableExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  return useRuntimeHostStatusSelector(environmentId, (entry) => {
    const capabilities = environmentId ? lastVerifiedRuntimeStatus(entry)?.capabilities : null
    return capabilities ? capabilities.includes(AGENT_SESSION_MOVE_RUNTIME_CAPABILITY) : true
  })
}

/** Moves the chat into `workspaceId` on its host and says how it went. True once moved. */
export async function moveOrcaChatToWorkspace(
  target: OrcaChatMoveTarget,
  workspaceId: string,
  workspaceLabel: string,
  /** Offered on the success toast as "Open Chat". */
  openChat?: () => void,
  /** `closeOpen`: the chat is open; the host stops it, if idle, and moves it. */
  options: {
    closeOpen?: boolean
    /** The move was refused after it had closed the chat's tab: put the tab back where it was. */
    reopenInPlace?: () => void
  } = {}
): Promise<boolean> {
  const { closeOpen = false } = options
  const failed = (): false => {
    toast.error(translate('chats.move.failed', "Couldn't move the chat"))
    return false
  }
  const callTarget = ipcOrRuntimeTargetForHostId(target.hostId)
  const host = parseRoutableExecutionHostId(target.hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  // Pinned to the pairing that listed the row: a re-paired machine must not receive the move.
  const pairingRevision = environmentId
    ? target.pairingRevision !== undefined
      ? resolveContinuedRuntimeEnvironmentRevision(environmentId, target.pairingRevision)
      : getRuntimeEnvironmentRevision(environmentId)
    : undefined
  if (!callTarget || (environmentId && pairingRevision === undefined)) {
    return failed()
  }
  if (
    environmentId &&
    !(await runtimeEnvironmentSupportsCapability(
      environmentId,
      closeOpen ? AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY : AGENT_SESSION_MOVE_RUNTIME_CAPABILITY
    ).catch(() => true))
  ) {
    toast.error(
      translate('chats.move.updateHost', 'Update {{host}} to move chats', {
        host: selectExecutionHostDisplayLabel(useAppStore.getState(), target.hostId)
      })
    )
    return false
  }
  try {
    const result = await callStructuredAgentSession<OrcaChatMoveResult>(
      callTarget,
      'agentSession.move',
      {
        sessionId: target.sessionId,
        worktree: `id:${workspaceId}`,
        ...(closeOpen ? { closeOpen } : {})
      },
      pairingRevision !== undefined ? { expectedEnvironmentPairingRevision: pairingRevision } : {}
    )
    if (result.outcome === 'refused') {
      toast.error(orcaChatMoveRefusalText(translate, result.reason))
      if (result.closed) {
        options.reopenInPlace?.()
      }
      return false
    }
    if (result.outcome === 'unchanged') {
      toast(
        translate('chats.move.unchanged', 'The chat is already in {{project}}', {
          project: workspaceLabel
        })
      )
      return false
    }
    if (closeOpen) {
      toast.success(
        translate('chats.move.openDone', 'Moved to {{project}}', { project: workspaceLabel })
      )
      return true
    }
    toast.success(
      translate('chats.move.done', 'Moved the chat to {{project}}', { project: workspaceLabel }),
      openChat
        ? { action: { label: translate('chats.move.openChat', 'Open Chat'), onClick: openChat } }
        : undefined
    )
    return true
  } catch {
    return failed()
  }
}
