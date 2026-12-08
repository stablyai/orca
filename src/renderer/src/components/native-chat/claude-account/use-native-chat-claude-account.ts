import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { AgentSessionClaudeAccount } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import { AGENT_SESSION_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { getClaudeAccountRosterSyncKey } from '@/components/status-bar/accounts/provider-account-sync-key'
import { useAppStore } from '@/store'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts,
  type OwnerAccountsState
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'

const noSubscription = (): (() => void) => () => {}

/** What on a paired host can move a chat's account: its Claude roster, names and selection.
 *  Usage updates on the same stream leave it unchanged, so they cause no re-read. */
function remoteAccountsKey(state: OwnerAccountsState | null): string {
  if (!state?.snapshot) {
    return state?.failure ?? 'pending'
  }
  const { accounts, activeAccountId, activeAccountIdsByRuntime, systemDefaultEmail } =
    state.snapshot.claude
  return JSON.stringify([
    state.failure === 'unreachable',
    activeAccountId,
    activeAccountIdsByRuntime?.host ?? null,
    systemDefaultEmail ?? null,
    accounts.map((account) => [account.id, account.email, account.displayName ?? null])
  ])
}

/** The Claude account a chat runs on and holds its history in, read as soon as the chat opens.
 *  Re-read after each turn, when the owning host's accounts change (this desktop's settings, or a
 *  paired host's accounts stream) and when that host's bots change. */
export function useNativeChatClaudeAccount(args: {
  sessionId: string
  target: RuntimeClientTarget
  /** A Claude chat the host has published. */
  enabled: boolean
  isWorking: boolean
  /** The chat's journal epoch: a rewind or clear commits a new one, moving where its history is. */
  epoch: string | null
}): AgentSessionClaudeAccount | null {
  const { sessionId, target, enabled, isWorking, epoch } = args
  const local = target.kind === 'local'
  // The local runtime is this build; a paired host must say it answers agentSession.claudeAccount.
  const remoteAnswers =
    useStructuredAgentSessionHostCapabilityState(
      enabled && !local ? target : null,
      AGENT_SESSION_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY
    ) === 'supported'
  const readable = enabled && (local || remoteAnswers)
  const localKey = useAppStore((state) =>
    local ? getClaudeAccountRosterSyncKey(state.settings) : ''
  )
  // A paired host's selection lives in its own settings; follow it on the host's shared stream.
  const environmentId = readable && target.kind === 'environment' ? target.environmentId : null
  const remoteKey = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        environmentId ? subscribeOwnerAccounts(environmentId, listener) : noSubscription(),
      [environmentId]
    ),
    () => (environmentId ? remoteAccountsKey(readOwnerAccounts(environmentId)) : '')
  )
  // Out of touch with the host, the chip can't vouch for the account its next send would use.
  const unreachable =
    environmentId !== null && readOwnerAccounts(environmentId)?.failure === 'unreachable'
  const selectionKey = local ? localKey : remoteKey
  const [shown, setShown] = useState<{ key: string; result: AgentSessionClaudeAccount } | null>(
    null
  )
  const key = JSON.stringify([sessionId, target])
  // A bot's account pin lives in its bot record, which no account key covers.
  const [botRevision, setBotRevision] = useState(0)
  useEffect(() => {
    if (!readable) {
      return
    }
    return onBotsChanged(
      () => setBotRevision((revision) => revision + 1),
      getRuntimeTargetHostId(target),
      {
        kinds: ['bot']
      }
    )
  }, [readable, target])
  useEffect(() => {
    if (!readable || isWorking) {
      return
    }
    let live = true
    void callStructuredAgentSession<AgentSessionClaudeAccount>(
      target,
      'agentSession.claudeAccount',
      { sessionId }
    )
      .catch(() => null)
      .then((result) => {
        // A failed read drops the last answer: the selection or pin may have moved since.
        if (live) {
          setShown(result ? { key, result } : null)
        }
      })
    return () => {
      live = false
    }
  }, [readable, isWorking, sessionId, target, key, selectionKey, botRevision, epoch])
  return readable && !unreachable && shown?.key === key ? shown.result : null
}
