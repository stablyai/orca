// Delete chat, the one flow every chat row's menu uses: the host that owns the chat deletes it.
import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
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
  confirmedBatch?: { stillSelected: () => boolean }
}

const SETTINGS_SECTION_ID = 'general-skip-delete-chat-confirm'

function runtimeEnvironmentOf(hostId: ExecutionHostId): string | null {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

export function orcaChatHostUpdateReason(hostLabel: string, t: Translate = translate): string {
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
  return lacksDelete ? orcaChatHostUpdateReason(label) : null
}

/** The batch caller owns both the confirmation and the result summary. */
export function useDeleteOrcaChat(): (target: OrcaChatDeleteTarget) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (target) => {
      const single = !target.confirmedBatch
      const state = useAppStore.getState()
      const environmentId = runtimeEnvironmentOf(target.hostId)
      const hostLabel = environmentId ? selectExecutionHostDisplayLabel(state, target.hostId) : null
      const callTarget = ipcOrRuntimeTargetForHostId(target.hostId)
      if (!callTarget) {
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
        if (single) {
          toast.error(translate('chats.delete.failed', "Couldn't delete the chat"))
        }
        return false
      }
      if (
        environmentId &&
        hostLabel &&
        !(await runtimeEnvironmentSupportsCapability(
          environmentId,
          AGENT_SESSION_DELETE_RUNTIME_CAPABILITY
        ).catch(() => true))
      ) {
        if (single) {
          toast.error(orcaChatHostUpdateReason(hostLabel))
        }
        return false
      }
      if (single && !state.settings?.skipDeleteChatConfirm) {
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
            onConfirmed: () =>
              persistConfirmationSkipPreference({
                updates: { skipDeleteChatConfirm: true },
                settingsSectionId: SETTINGS_SECTION_ID,
                // The throwing write, so a failed save says so instead of claiming it.
                updateSettings: state.updateSettingsOrThrow,
                openSettingsPage: state.openSettingsPage,
                openSettingsTarget: state.openSettingsTarget
              })
          }
        })
        if (!confirmed) {
          return false
        }
      }
      if (target.confirmedBatch && !target.confirmedBatch.stillSelected()) {
        return false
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
        if (single) {
          toast.error(orcaChatDeleteRefusalText(translate, result.reason))
        }
      } catch {
        if (single) {
          toast.error(translate('chats.delete.failed', "Couldn't delete the chat"))
        }
      }
      return false
    },
    [confirm]
  )
}
