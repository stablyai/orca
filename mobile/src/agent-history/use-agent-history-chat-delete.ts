import { useState } from 'react'
import { Trash2 } from 'lucide-react-native'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY,
  orcaChatDeleteRefusalText
} from '#shared/agent-session/chat-deletion/orca-chat-delete'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { failToast } from '../components/feedback/fail-toast'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useWorkspaceHostName } from '../worktree/execution-hosts/use-workspace-host-name'
import type { MobileResumeOperationOwnership } from './use-mobile-resume-operation-ownership'

export type HistoryMenu = {
  session: AiVaultSession
  // A confirmation must still belong to the connection that showed the row.
  ownership: MobileResumeOperationOwnership
}

export function useAgentHistoryChatDelete(args: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  menu: HistoryMenu | null
  isBusy: () => boolean
  setBusySessionId: (id: string | null) => void
  showToast: (message: string) => void
  onDeleted: (sessionId: string) => void
}) {
  const t = useMobileTranslation()
  const offered = useRouteCapability(AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY)
  const host = useWorkspaceHostName(args.hostId)
  const { client, connState, menu, isBusy, setBusySessionId, showToast, onDeleted } = args
  const [pending, setPending] = useState<{
    ownership: MobileResumeOperationOwnership
    rowId: string
    sessionId: string
    title: string
    host: string
    client: RpcClient
  } | null>(null)

  // Provider-only transcripts have no Orca chat to delete. Never use the provider or row id here.
  const id = menu?.session.structuredSession?.sessionId
  const action: ActionSheetAction | null =
    menu &&
    client &&
    connState === 'connected' &&
    offered &&
    id &&
    isOrcaSessionId(id) &&
    !isBotGroupMemberSession(id)
      ? {
          id: 'delete-chat',
          label: t('bots.chats.delete', 'Delete chat'),
          icon: Trash2,
          destructive: true,
          closeBeforePress: true,
          onPress: () => {
            const title =
              menu.session.title.trim().replace(/\s+/g, ' ') ||
              t('agentHistory.sessionCard.untitledSession', 'Untitled thread')
            setPending({
              ownership: menu.ownership,
              rowId: menu.session.id,
              sessionId: id,
              title: title.length > 72 ? `${sliceAtGraphemeCodeUnitLimit(title, 72)}…` : title,
              host,
              client
            })
          }
        }
      : null

  const remove = async () => {
    if (!pending || isBusy() || !pending.ownership.isTopRoute()) {
      return
    }
    setBusySessionId(pending.rowId)
    try {
      pending.ownership.assertCurrentOwner()
      const result = await callAgentSession(
        pending.client,
        'agentSession.delete',
        { sessionId: pending.sessionId },
        120_000,
        { failWhenDisconnected: true }
      )
      if (result.outcome === 'deleted' || result.reason === 'not-found') {
        onDeleted(pending.sessionId)
      } else {
        failToast(showToast, orcaChatDeleteRefusalText(t, result.reason))
      }
    } catch {
      failToast(showToast, t('chats.delete.failed', "Couldn't delete the chat"))
    } finally {
      setBusySessionId(null)
    }
  }

  const confirm = pending
    ? {
        title: t('chats.delete.title', 'Delete this chat?'),
        message: t(
          'chats.delete.historyDescription',
          '“{{title}}” will be removed from Orca history and search on {{host}}. The agent’s own transcript stays. This can’t be undone.',
          { host: pending.host, title: pending.title }
        ),
        confirmLabel: t('chats.delete.action', 'Delete'),
        destructive: true,
        onConfirm: () => void remove(),
        onCancel: () => setPending(null)
      }
    : null
  return { action, confirm }
}
