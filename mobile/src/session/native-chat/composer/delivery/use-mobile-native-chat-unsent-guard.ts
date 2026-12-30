import { useCallback } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { AgentStatusEntry } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import {
  parseUnsentTerminalInput,
  readsAgentInputBox,
  readUnsentTerminalInput,
  terminalOnlyWords
} from '../../../../../../src/shared/agent-session/view/unsent-terminal-input'
import { askMobileTerminalDiscard } from '../../history/MobileTerminalLossConfirm'
import { deliverTerminalWords, holdTerminalWords } from '../drafts/mobile-unsent-terminal-words'
import { readMobileTerminalDraft, type MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { isMobileNativeChatInputStale } from './mobile-native-chat-stale-input'

/** A send empties the agent's input line first, so what a person left there is asked about, or
 *  saved before anything is written. Null keeps the terminal as it is; otherwise the result is told
 *  whether the send went. */
async function admitMobileNativeChatUnsent(args: {
  client: RpcClient
  terminal: string
  agent: string | null | undefined
  scopeKey: string
  /** What the composer already took from that line. */
  heldText: string | null
  status: AgentStatusEntry | null | undefined
  refuse: () => void
}): Promise<((accepted: boolean) => Promise<void>) | null> {
  const { client, terminal, scopeKey } = args
  // Left there by this phone's own unfinished send, which clears it.
  if (isMobileNativeChatInputStale(terminal)) {
    return async () => {}
  }
  const read = await readMobileTerminalDraft(client, terminal)
  const unsent = readsAgentInputBox(args.agent ?? '')
    ? readUnsentTerminalInput(read)
    : read && parseUnsentTerminalInput(read.draft ?? '')
  if (!unsent) {
    args.refuse()
    return null
  }
  if (unsent.loss && !(await askMobileTerminalDiscard(unsent.loss))) {
    return null
  }
  const words = terminalOnlyWords(unsent.words, args.heldText, args.status ?? undefined)
  if (!words) {
    return async () => {}
  }
  const [hostId = '', worktreeId = '', tabId = ''] = scopeKey.split('\0')
  const kept = holdTerminalWords(hostId, worktreeId, tabId)
  if (!(await kept.keep(words))) {
    await kept.settle(() => true)
    args.refuse()
    return null
  }
  return async (accepted) => {
    await kept.settle(
      async () =>
        !accepted && (await readMobileTerminalDraft(client, terminal))?.draft === read?.draft
    )
    // A tab on screen: its own list may not come again for a while.
    await deliverTerminalWords(hostId, worktreeId, [{ type: 'terminal', id: tabId }])
  }
}

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

/** `send`, asking about or saving first what a person left in the terminal it clears. */
export function useMobileNativeChatUnsentGuard(args: {
  /** Null while nothing goes to a terminal. */
  client: RpcClient | null
  agent: string | null | undefined
  activeHandleRef: { readonly current: string | null }
  scopeKey: string | null
  readSeededLaunchDraft: () => string | null
  readAgentStatus: (() => AgentStatusEntry | null | undefined) | undefined
  onSendError: (message: string) => void
  send: Send
}): Send {
  const { client, agent, activeHandleRef, scopeKey, send, onSendError } = args
  const { readSeededLaunchDraft, readAgentStatus } = args
  return useCallback(
    async (text, intent) => {
      const terminal = activeHandleRef.current
      if (!client || !terminal || !scopeKey) {
        return send(text, intent)
      }
      const settle = await admitMobileNativeChatUnsent({
        client,
        terminal,
        agent,
        scopeKey,
        heldText: readSeededLaunchDraft(),
        status: readAgentStatus?.(),
        refuse: () =>
          onSendError(
            translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
          )
      })
      if (!settle) {
        return false
      }
      let accepted = false
      try {
        accepted = activeHandleRef.current === terminal && (await send(text, intent))
      } finally {
        await settle(accepted)
      }
      return accepted
    },
    [
      activeHandleRef,
      agent,
      client,
      onSendError,
      readAgentStatus,
      readSeededLaunchDraft,
      scopeKey,
      send
    ]
  )
}
