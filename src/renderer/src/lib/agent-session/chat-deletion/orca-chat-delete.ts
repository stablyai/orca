// Delete chat, the one flow every chat row's menu uses: the host that owns the chat deletes it.
import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { resolveContinuedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AGENT_SESSION_DELETE_RUNTIME_CAPABILITY,
  orcaChatDeleteRefusalText,
  type OrcaChatDeleteResult
} from '../../../../../shared/agent-session/chat-deletion/orca-chat-delete'

export type OrcaChatDeleteTarget = {
  /** The host that owns the chat's store. */
  hostId: ExecutionHostId
  sessionId: string
  /** The pairing that listed the chat (Session History's row); else the current one when asked. */
  pairingRevision?: number
}

function runtimeEnvironmentOf(hostId: ExecutionHostId): string | null {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

function hostUpdateReason(hostLabel: string, t: Translate = translate): string {
  return t('chats.delete.updateHost', 'Update {{host}} to delete chats', { host: hostLabel })
}

/** A group room's chats carry the room's messages, so Session History doesn't delete them. */
export function orcaChatGroupDeleteReason(t: Translate = translate): string {
  return orcaChatDeleteRefusalText(t, 'group')
}

/** Why the host can't delete chats: an older paired server. Null while unknown, so a click asks. */
export function useOrcaChatDeleteHostReason(hostId: ExecutionHostId): string | null {
  const environmentId = runtimeEnvironmentOf(hostId)
  const label = useAppStore((s) => selectExecutionHostDisplayLabel(s, hostId))
  const lacksDelete = useRuntimeHostStatusSelector(environmentId, (entry) => {
    const capabilities = environmentId ? lastVerifiedRuntimeStatus(entry)?.capabilities : null
    return capabilities ? !capabilities.includes(AGENT_SESSION_DELETE_RUNTIME_CAPABILITY) : false
  })
  return lacksDelete ? hostUpdateReason(label) : null
}

/** Confirms, unless the owner chose not to be asked, then deletes on the chat's host. True once deleted.
 *  With `closeInstead` it always asks, offers Close too, and closes a chat that can't be deleted. */
export function useDeleteOrcaChat(): (
  target: OrcaChatDeleteTarget,
  closeInstead?: () => void
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (target, closeInstead) => {
      const cannotDelete = (message: string): false => {
        if (closeInstead) {
          closeInstead()
        } else {
          toast.error(message)
        }
        return false
      }
      const state = useAppStore.getState()
      const environmentId = runtimeEnvironmentOf(target.hostId)
      const hostLabel = environmentId ? selectExecutionHostDisplayLabel(state, target.hostId) : null
      const callTarget = ipcOrRuntimeTargetForHostId(target.hostId)
      if (!callTarget) {
        closeInstead?.()
        return false
      }
      // Pinned before the prompt: a re-pair while it is open must not receive the delete.
      const pairingRevision = environmentId
        ? resolveContinuedRuntimeEnvironmentRevision(
            pairingEnvironmentId(environmentId),
            target.pairingRevision
          )
        : undefined
      if (environmentId && pairingRevision === undefined) {
        // No pairing to pin (the row's was replaced by another machine, or none is known yet).
        return cannotDelete(translate('chats.delete.failed', "Couldn't delete the chat"))
      }
      if (
        environmentId &&
        hostLabel &&
        !(await runtimeEnvironmentSupportsCapability(
          environmentId,
          AGENT_SESSION_DELETE_RUNTIME_CAPABILITY
        ).catch(() => true))
      ) {
        return cannotDelete(hostUpdateReason(hostLabel))
      }
      if (closeInstead) {
        const confirmed = await confirm({
          title: translate('chats.closeOrDelete.title', 'Close or delete this chat?'),
          description: hostLabel
            ? translate(
                'chats.closeOrDelete.descriptionHost',
                "A closed chat stays in Session History. Deleting removes it from {{host}} and can't be undone.",
                { host: hostLabel }
              )
            : translate(
                'chats.closeOrDelete.description',
                "A closed chat stays in Session History. Deleting it can't be undone."
              ),
          alternative: {
            label: translate('chats.closeOrDelete.close', 'Close'),
            onSelected: closeInstead
          },
          confirmLabel: translate('bots.chats.delete', 'Delete chat'),
          confirmVariant: 'destructive',
          initialFocus: 'alternative'
        })
        if (!confirmed) {
          return false
        }
      } else if (!state.settings?.skipDeleteChatConfirm) {
        const confirmed = await confirm({
          title: translate('chats.delete.title', 'Delete this chat?'),
          description: hostLabel
            ? translate(
                'chats.delete.descriptionHost',
                "Removes this chat from {{host}}. This can't be undone.",
                { host: hostLabel }
              )
            : translate('chats.delete.undone', "This can't be undone."),
          confirmLabel: translate('chats.delete.action', 'Delete'),
          confirmVariant: 'destructive',
          dontAskAgain: {
            onConfirmed: () => persistConfirmationSkipPreference('skipDeleteChatConfirm')
          }
        })
        if (!confirmed) {
          return false
        }
      }
      try {
        const result = await callStructuredAgentSession<OrcaChatDeleteResult>(
          callTarget,
          'agentSession.delete',
          { sessionId: target.sessionId },
          pairingRevision !== undefined
            ? { expectedEnvironmentPairingRevision: pairingRevision }
            : {}
        )
        // Not found: another delete got there first, so the chat is gone all the same.
        if (result.outcome === 'deleted' || result.reason === 'not-found') {
          return true
        }
        toast.error(orcaChatDeleteRefusalText(translate, result.reason))
      } catch {
        toast.error(translate('chats.delete.failed', "Couldn't delete the chat"))
      }
      return false
    },
    [confirm]
  )
}
