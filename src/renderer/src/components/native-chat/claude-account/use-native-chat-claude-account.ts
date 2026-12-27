import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  AgentSessionClaudeAccount,
  AgentSessionClaudePin
} from '#shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import { AGENT_SESSION_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { getClaudeAccountRosterSyncKey } from '@/components/status-bar/accounts/provider-account-sync-key'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { remoteClaudeAccountsKey } from './native-chat-claude-account-remote-key'

/** A chat's account pin as its sign-in needs it; `pending` while the host is still asked whether it
 *  has one, `unknown` once it couldn't say; undefined when it has none. */
export type NativeChatClaudePin = AgentSessionClaudePin | 'unknown' | 'pending' | undefined

// Without another read, a chat whose host briefly failed to answer would keep no Sign in.
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000]

/** The accounts and selection, and the folder Settings gives System default's launches. */
function localClaudeAccountsKey(settings: GlobalSettings | null): string {
  const configDir = settings?.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR ?? ''
  return `${getClaudeAccountRosterSyncKey(settings)}:${configDir}`
}

const noSubscription = (): (() => void) => () => {}

/** Whether an answer says for sure if the chat is pinned. */
function settlesPin(
  result: AgentSessionClaudeAccount | null,
  mayBeBotChat: boolean
): result is AgentSessionClaudeAccount {
  return (
    result !== null && !(mayBeBotChat && result.status === 'none' && result.recordMissing === true)
  )
}

/** The Claude account a chat runs on and holds its history in, read as soon as the chat opens.
 *  A turn running then doesn't hold that first read. Re-read after each turn, when the owning host's
 *  accounts change (this desktop's settings, or a paired host's accounts stream) and when that
 *  host's bots change. */
export function useNativeChatClaudeAccount(args: {
  sessionId: string
  target: RuntimeClientTarget
  /** Runs in a folder workspace, the only kind a bot lives in. */
  mayBeBotChat: boolean
  /** A Claude chat the host has published. */
  enabled: boolean
  isWorking: boolean
  /** The chat's journal epoch: a rewind or clear commits a new one, moving where its history is. */
  epoch: string | null
}): { account: AgentSessionClaudeAccount | null; pin: NativeChatClaudePin } {
  const { sessionId, target, mayBeBotChat, enabled, isWorking, epoch } = args
  const local = target.kind === 'local'
  // The local runtime is this build; a paired host must say it answers agentSession.claudeAccount.
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    enabled && !local ? target : null,
    AGENT_SESSION_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY
  )
  const remoteAnswers = remoteCapability === 'supported'
  const readable = enabled && (local || remoteAnswers)
  const localKey = useAppStoreKeyWhen(local, 'settings', localClaudeAccountsKey, '')
  // A paired host's selection lives in its own settings; follow it on the host's shared stream.
  const environmentId = readable && target.kind === 'environment' ? target.environmentId : null
  const remoteKey = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        environmentId ? subscribeOwnerAccounts(environmentId, listener) : noSubscription(),
      [environmentId]
    ),
    () => (environmentId ? remoteClaudeAccountsKey(readOwnerAccounts(environmentId)) : '')
  )
  // Out of touch with the host, the chip can't vouch for the account its next send would use.
  const unreachable =
    environmentId !== null && readOwnerAccounts(environmentId)?.failure === 'unreachable'
  const selectionKey = local ? localKey : remoteKey
  const [shown, setShown] = useState<{
    key: string
    botRevision: number
    /** Reads in a row that didn't settle the pin. */
    failures: number
    result: AgentSessionClaudeAccount | null
  } | null>(null)
  const [retry, setRetry] = useState(0)
  const reading = useRef(false)
  const key = JSON.stringify([sessionId, target])
  // A bot's account pin lives in its bot record, which no account key covers.
  const [botRevision, setBotRevision] = useState(0)
  useEffect(() => {
    if (!readable || !mayBeBotChat) {
      return
    }
    return onBotsChanged(
      () => setBotRevision((revision) => revision + 1),
      getRuntimeTargetHostId(target),
      {
        kinds: ['bot']
      }
    )
  }, [readable, mayBeBotChat, target])
  // A chat opened mid-turn still asks once; after that a turn holds reads until it ends.
  const paused = isWorking && shown?.key === key
  useEffect(() => {
    if (!isWorking) {
      return
    }
    return () => {
      // The turn may have changed what a read still running answers; ask again.
      if (reading.current) {
        setRetry((count) => count + 1)
      }
    }
  }, [isWorking])
  useEffect(() => {
    if (!readable || paused) {
      return
    }
    let live = true
    reading.current = true
    void callStructuredAgentSession<AgentSessionClaudeAccount>(
      target,
      'agentSession.claudeAccount',
      { sessionId }
    )
      .catch(() => null)
      .then((result) => {
        if (!live) {
          return
        }
        reading.current = false
        // A failed read drops the last answer: the selection or pin may have moved since.
        setShown((last) => {
          const before = last?.key === key ? last : null
          const settled = settlesPin(result, mayBeBotChat)
          return {
            key,
            botRevision,
            result,
            failures: settled ? 0 : (before?.failures ?? 0) + 1
          }
        })
      })
    return () => {
      live = false
      reading.current = false
    }
  }, [
    readable,
    paused,
    sessionId,
    target,
    key,
    selectionKey,
    botRevision,
    epoch,
    mayBeBotChat,
    retry
  ])
  const retryDelay = shown?.key === key ? RETRY_DELAYS_MS[shown.failures - 1] : undefined
  useEffect(() => {
    if (retryDelay === undefined) {
      return
    }
    const timer = setTimeout(() => {
      // A newer read already asks again; a retry would only discard its answer.
      if (!reading.current) {
        setRetry((count) => count + 1)
      }
    }, retryDelay)
    return () => clearTimeout(timer)
  }, [retryDelay])
  const answer = readable && shown?.key === key ? shown : null
  // A bot change may have moved the pin, so its last answer no longer says what to sign in.
  const current = answer && (!mayBeBotChat || answer.botRevision === botRevision)
  const pinAnswer = current && settlesPin(answer.result, mayBeBotChat) ? answer.result : null
  // A paired host without this capability can't say, so its sign-in stays as it was.
  const cannotSay = enabled && !local && remoteCapability === 'unsupported'
  const pending =
    readable &&
    (!answer || (mayBeBotChat && (answer.botRevision !== botRevision || retryDelay !== undefined)))
  return {
    account: unreachable ? null : (answer?.result ?? null),
    pin: pinAnswer ? pinAnswer.pin : cannotSay ? undefined : pending ? 'pending' : 'unknown'
  }
}
