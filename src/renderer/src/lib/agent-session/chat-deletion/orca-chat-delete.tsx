// Delete chat, the one flow every chat row's menu uses: the host that owns the chat deletes it.
import { useCallback, useId } from 'react'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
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
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AGENT_SESSION_DELETE_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROVIDER_HISTORY_RUNTIME_CAPABILITY,
  isProviderHistoryChange,
  orcaChatDeleteRefusalText,
  type OrcaChatDeleteOptions,
  type OrcaChatDeleteResult,
  type ProviderHistoryAction,
  type ProviderHistoryChange
} from '../../../../../shared/agent-session/chat-deletion/orca-chat-delete'

export type OrcaChatDeleteTarget = {
  /** The host that owns the chat's store. */
  hostId: ExecutionHostId
  sessionId: string
  /** The pairing that listed the chat (Session History's row); else the current one when asked. */
  pairingRevision?: number
  onDeleted?: () => void
}

const SETTINGS_SECTION_ID = 'general-skip-delete-chat-confirm'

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
  const label = useAppStoreFields(
    [
      'settings',
      'runtimeEnvironments',
      'runtimeStatusByEnvironmentId',
      'sshTargetLabels',
      'removedSshTargetLabels',
      'sshStateByEnvironment'
    ],
    (state) => selectExecutionHostDisplayLabel(state, hostId)
  )
  const lacksDelete = useRuntimeHostStatusSelector(environmentId, (entry) => {
    const capabilities = environmentId ? lastVerifiedRuntimeStatus(entry)?.capabilities : null
    return capabilities ? !capabilities.includes(AGENT_SESSION_DELETE_RUNTIME_CAPABILITY) : false
  })
  return lacksDelete ? hostUpdateReason(label) : null
}

function ProviderHistoryChoices({
  actions,
  onChoice
}: {
  actions: readonly ProviderHistoryChange[]
  onChoice: (action: ProviderHistoryAction) => void
}): React.JSX.Element {
  const id = useId()
  const t = useTranslate()
  const labels = {
    keep: t('chats.delete.keepHistory', 'Keep saved agent session'),
    archive: t('chats.delete.archiveHistory', 'Archive saved agent session'),
    delete: t('chats.delete.deleteHistory', 'Delete saved agent session')
  }
  return (
    <RadioGroup
      aria-label={t('chats.delete.providerHistory', 'Saved agent session')}
      defaultValue="keep"
      onValueChange={(value) => {
        if (value === 'keep' || isProviderHistoryChange(value)) {
          onChoice(value)
        }
      }}
    >
      {(['keep', ...actions] as const).map((action) => (
        <div key={action} className="flex items-center gap-2">
          <RadioGroupItem value={action} id={`${id}-${action}`} />
          <Label htmlFor={`${id}-${action}`}>{labels[action]}</Label>
        </div>
      ))}
    </RadioGroup>
  )
}

/** Confirms, unless the owner chose not to be asked, then deletes on the chat's host. True once deleted. */
export function useDeleteOrcaChat(): (target: OrcaChatDeleteTarget) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (target) => {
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
        toast.error(translate('chats.delete.failed', "Couldn't delete the chat"))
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
        toast.error(hostUpdateReason(hostLabel))
        return false
      }
      const callOptions =
        pairingRevision !== undefined ? { expectedEnvironmentPairingRevision: pairingRevision } : {}
      let options: OrcaChatDeleteOptions = { actions: [] }
      try {
        if (
          !environmentId ||
          (await runtimeEnvironmentSupportsCapability(
            environmentId,
            AGENT_SESSION_PROVIDER_HISTORY_RUNTIME_CAPABILITY
          ))
        ) {
          options = await callStructuredAgentSession<OrcaChatDeleteOptions>(
            callTarget,
            'agentSession.deleteOptions',
            { sessionId: target.sessionId },
            callOptions
          )
        }
      } catch {
        options = { actions: [], historyCheckUnavailable: true }
      }
      const { actions, historyCheckUnavailable } = options
      const choice: { action: ProviderHistoryAction } = { action: 'keep' }
      if (actions.length > 0 || historyCheckUnavailable || !state.settings?.skipDeleteChatConfirm) {
        const description = hostLabel
          ? translate(
              'chats.delete.descriptionHost',
              "Removes this chat from {{host}}. This can't be undone.",
              { host: hostLabel }
            )
          : translate('chats.delete.undone', "This can't be undone.")
        const confirmed = await confirm({
          title: translate('chats.delete.title', 'Delete this chat?'),
          description: historyCheckUnavailable
            ? `${description} ${translate(
                'chats.delete.historyOptionsFailed',
                "Orca couldn't verify every saved agent session option."
              )}`
            : description,
          confirmLabel:
            historyCheckUnavailable && actions.length === 0
              ? translate('chats.delete.keepUnverifiedAction', 'Delete chat and keep saved session')
              : translate('chats.delete.action', 'Delete'),
          confirmVariant: 'destructive',
          ...(actions.length > 0
            ? {
                details: (
                  <ProviderHistoryChoices
                    actions={actions}
                    onChoice={(action) => {
                      choice.action = action
                    }}
                  />
                )
              }
            : historyCheckUnavailable
              ? {}
              : {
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
        })
        if (!confirmed) {
          return false
        }
      }
      const providerAction = choice.action
      let delivered = false
      const runDelete = async (): Promise<boolean> => {
        let result: OrcaChatDeleteResult
        try {
          result = await callStructuredAgentSession<OrcaChatDeleteResult>(
            callTarget,
            'agentSession.delete',
            {
              sessionId: target.sessionId,
              ...(providerAction === 'keep' ? {} : { providerAction })
            },
            callOptions
          )
        } catch {
          // The host can commit the deletion before the response is lost.
          toast.error(
            translate('chats.delete.unconfirmed', "Couldn't confirm whether the chat was deleted"),
            {
              duration: Infinity,
              action: {
                label: translate('common.retry', 'Retry'),
                onClick: () => void runDelete()
              }
            }
          )
          return false
        }

        if (result.outcome === 'refused' && result.reason !== 'not-found') {
          toast.error(orcaChatDeleteRefusalText(translate, result.reason))
          return false
        }

        if (result.outcome === 'deleted' && result.providerHistory === 'pending') {
          toast.error(
            translate(
              'chats.delete.providerHistoryPending',
              'Chat deleted. The saved agent session could not be fully cleaned up.'
            ),
            {
              duration: Infinity,
              action: {
                label: translate('common.retry', 'Retry'),
                onClick: () => void runDelete()
              }
            }
          )
        } else if (result.outcome === 'deleted' && result.providerHistory === 'complete') {
          toast.success(
            providerAction === 'archive'
              ? translate('chats.delete.historyArchived', 'Chat deleted and saved session archived')
              : translate('chats.delete.historyDeleted', 'Chat and saved session deleted')
          )
        }

        if (!delivered) {
          delivered = true
          target.onDeleted?.()
        }
        return true
      }
      return runDelete()
    },
    [confirm]
  )
}
