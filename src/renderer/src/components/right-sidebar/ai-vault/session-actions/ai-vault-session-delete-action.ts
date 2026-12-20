import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { AI_VAULT_DELETE_SESSION_RUNTIME_CAPABILITY } from '../../../../../../shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store/index'
import { AGENT_SESSION_DELETE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/chat-deletion/orca-chat-delete'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import {
  orcaChatGroupDeleteReason,
  orcaChatHostUpdateReason,
  useDeleteOrcaChat
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { forgetAiVaultSessionResult } from '../scanning/ai-vault-session-result-cache'
import '../session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  aiVaultSessionDeleteBlockedReason,
  aiVaultSessionDeleteTarget,
  aiVaultSessionHostUpdateRequiredReason,
  aiVaultSessionRuntimeEnvironmentId,
  type AiVaultSessionDeleteHost
} from './ai-vault-session-deletability'
import {
  closeAiVaultSessionTabs,
  executeAiVaultSessionDeleteWithTabClose
} from './ai-vault-session-delete-tabs'

export function aiVaultDeleteSupported(
  session: AiVaultSession,
  capabilities: readonly string[] | undefined
): boolean | null {
  const capability = session.structuredSession
    ? AGENT_SESSION_DELETE_RUNTIME_CAPABILITY
    : AI_VAULT_DELETE_SESSION_RUNTIME_CAPABILITY
  return capabilities?.includes(capability) ?? null
}

export function aiVaultRowDeleteReason(
  session: AiVaultSession,
  host: AiVaultSessionDeleteHost,
  hasSource: boolean
): string | null {
  if (!hasSource) {
    return translate(
      'auto.components.right.sidebar.AiVaultSearchEvidence.sourceActionsUnavailable',
      'The transcript source is unavailable.'
    )
  }
  const chat = session.structuredSession
  if (!chat) {
    return aiVaultSessionDeleteBlockedReason(session, host)
  }
  if (isBotGroupMemberSession(chat.sessionId)) {
    return orcaChatGroupDeleteReason()
  }
  return host.deleteSupported === false ? orcaChatHostUpdateReason(host.label) : null
}

export function useAiVaultSessionDeleteHost(session: AiVaultSession): AiVaultSessionDeleteHost {
  const label = useAppStore((s) => selectExecutionHostDisplayLabel(s, session.executionHostId))
  const environmentId = aiVaultSessionRuntimeEnvironmentId(session)
  // Subscribe to the host's verified status so an in-place host update re-enables Delete.
  const deleteSupported = useRuntimeHostStatusSelector(environmentId, (entry) => {
    if (!environmentId) {
      return true
    }
    return aiVaultDeleteSupported(session, lastVerifiedRuntimeStatus(entry)?.capabilities)
  })
  return { label, deleteSupported }
}

const HOST_PROBE_FEEDBACK_DELAY_MS = 1000

// An unreachable host fails the delete itself; only a definite "no" stops before the dialog.
async function runtimeHostLacksDelete(environmentId: string, hostLabel: string): Promise<boolean> {
  // The menu has closed, so a slow host needs visible feedback before its dialog appears.
  let feedback: string | number | undefined
  const timer = setTimeout(() => {
    feedback = toast.loading(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.sessionDeleteCheckingHost',
        'Checking {{value0}}…',
        {
          value0: hostLabel
        }
      )
    )
  }, HOST_PROBE_FEEDBACK_DELAY_MS)
  try {
    return !(await runtimeEnvironmentSupportsCapability(
      environmentId,
      AI_VAULT_DELETE_SESSION_RUNTIME_CAPABILITY
    ))
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    if (feedback !== undefined) {
      toast.dismiss(feedback)
    }
  }
}

function requestTranscriptDelete(session: AiVaultSession, pairingRevision: number | undefined) {
  return window.api.aiVault.deleteSession({
    agent: session.agent,
    sessionId: session.sessionId,
    filePath: session.filePath,
    executionHostId: session.executionHostId,
    ...(pairingRevision !== undefined
      ? { expectedEnvironmentPairingRevision: pairingRevision }
      : {})
  })
}

export function useAiVaultSessionDeleteAction({
  refresh,
  onDeleted
}: {
  refresh: (options: { force: boolean }) => Promise<void>
  onDeleted?: (session: AiVaultSession) => void
}) {
  const confirm = useConfirmationDialog()
  const pendingSessionIds = useRef(new Set<string>())

  const deleteChat = useDeleteOrcaChat()
  const runDelete = useCallback(
    async (session: AiVaultSession) => {
      const chat = session.structuredSession
      if (chat) {
        if (
          await deleteChat({
            hostId: session.executionHostId,
            sessionId: chat.sessionId,
            pairingRevision: session.hostPairingRevision
          })
        ) {
          closeAiVaultSessionTabs(session)
          forgetAiVaultSessionResult(session.id)
          onDeleted?.(session)
          void refresh({ force: true })
        }
        return
      }
      const { environmentId, pairingRevision } = aiVaultSessionDeleteTarget(session)
      const hostLabel = selectExecutionHostDisplayLabel(
        useAppStore.getState(),
        session.executionHostId
      )
      if (environmentId && (await runtimeHostLacksDelete(environmentId, hostLabel))) {
        toast.error(aiVaultSessionHostUpdateRequiredReason(hostLabel))
        return
      }
      const confirmed = await confirm({
        title: translate('common.delete', 'Delete'),
        description: environmentId
          ? translate(
              'auto.components.right.sidebar.AiVaultSessionDeleteDialog.remoteDescription',
              '"{{value0}}" will be deleted from {{value2}}. Once deleted, it will no longer be resumable from {{value1}}\'s own command line either.',
              { value0: session.title, value1: agentLabel(session.agent), value2: hostLabel }
            )
          : translate(
              'auto.components.right.sidebar.AiVaultSessionDeleteDialog.description',
              '"{{value0}}" will be deleted. Once deleted, it will no longer be resumable from {{value1}}\'s own command line either.',
              { value0: session.title, value1: agentLabel(session.agent) }
            ),
        confirmLabel: translate(
          'auto.components.right.sidebar.AiVaultSessionDeleteDialog.confirm',
          'Delete'
        ),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      try {
        const result = await executeAiVaultSessionDeleteWithTabClose({
          session,
          requestDelete: () => requestTranscriptDelete(session, pairingRevision)
        })
        if (
          result.outcome === 'rejected' &&
          (result.reason === 'host-update-required' ||
            (environmentId !== null && result.reason === 'unsupported-agent'))
        ) {
          toast.error(aiVaultSessionHostUpdateRequiredReason(hostLabel))
          return
        }
        if (result.outcome !== 'deleted') {
          // Use one failure message rather than exposing raw main-side reasons.
          throw new Error(result.outcome)
        }
        forgetAiVaultSessionResult(session.id)
        onDeleted?.(session)
        toast.success(
          translate('auto.components.right.sidebar.AiVaultPanel.sessionDeleted', 'Session deleted')
        )
        // Main already invalidated its caches; this is only for immediate UX.
        void refresh({ force: true })
      } catch {
        toast.error(
          translate(
            'auto.components.right.sidebar.AiVaultPanel.sessionDeleteFailed',
            "Couldn't delete the session"
          )
        )
      }
    },
    [confirm, refresh, onDeleted, deleteChat]
  )

  const requestDelete = useCallback(
    async (session: AiVaultSession) => {
      // One flow per row: repeated clicks during a slow host check must not stack dialogs.
      if (pendingSessionIds.current.has(session.id)) {
        return
      }
      pendingSessionIds.current.add(session.id)
      try {
        await runDelete(session)
      } finally {
        pendingSessionIds.current.delete(session.id)
      }
    },
    [runDelete]
  )

  const deleteConfirmedSession = useCallback(
    async (session: AiVaultSession, stillSelected: () => boolean): Promise<boolean> => {
      if (pendingSessionIds.current.has(session.id)) {
        return false
      }
      pendingSessionIds.current.add(session.id)
      const remove = async (): Promise<boolean> => {
        const { environmentId, pairingRevision } = aiVaultSessionDeleteTarget(session)
        if (environmentId && pairingRevision === undefined) {
          return false
        }
        if (
          environmentId &&
          !session.structuredSession &&
          !(await runtimeEnvironmentSupportsCapability(
            environmentId,
            AI_VAULT_DELETE_SESSION_RUNTIME_CAPABILITY
          ).catch(() => true))
        ) {
          return false
        }
        // A session can reopen while its host is being checked.
        const deleted = session.structuredSession
          ? await deleteChat({
              hostId: session.executionHostId,
              sessionId: session.structuredSession.sessionId,
              pairingRevision,
              confirmedBatch: { stillSelected }
            })
          : stillSelected() &&
            (await requestTranscriptDelete(session, pairingRevision)).outcome === 'deleted'
        if (deleted) {
          forgetAiVaultSessionResult(session.id)
          onDeleted?.(session)
        }
        return deleted
      }
      return remove().finally(() => pendingSessionIds.current.delete(session.id))
    },
    [deleteChat, onDeleted]
  )

  return { requestDelete, deleteConfirmedSession }
}
