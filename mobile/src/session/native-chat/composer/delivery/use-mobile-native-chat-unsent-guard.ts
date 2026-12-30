import { useCallback } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { AgentStatusEntry } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import { agreeToClearTerminalLine } from '../../../../../../src/shared/agent-session/view/agree-to-clear-terminal-line'
import {
  isSameTerminalText,
  type UnsentTerminalInput
} from '../../../../../../src/shared/agent-session/view/unsent-terminal-input'
import { askMobileTerminalDiscard } from '../../history/MobileTerminalLossConfirm'
import { holdTerminalWords } from '../drafts/mobile-unsent-terminal-words'
import {
  readMobileTerminalDraft,
  unsentMobileTerminalInput,
  type MobileNativeChatSendIntent
} from './mobile-native-chat-send'
import { isMobileNativeChatInputStale } from './mobile-native-chat-stale-input'

/** A send empties the agent's input line first, so what a person left there is asked about, or
 *  saved before anything is written. Null keeps the terminal as it is; otherwise the result is told
 *  whether the send went. */
async function admitMobileNativeChatUnsent(args: {
  client: RpcClient
  terminal: string
  scopeKey: string
  /** What the composer already took from that line. */
  heldText: string | null
  status: AgentStatusEntry | null | undefined
  refuse: () => void
}): Promise<((accepted: boolean) => Promise<void>) | null> {
  const { client, terminal, scopeKey, heldText, status } = args
  const read = (): ReturnType<typeof readMobileTerminalDraft> =>
    readMobileTerminalDraft(client, terminal)
  const settled = await agreeToClearTerminalLine(
    read,
    askMobileTerminalDiscard,
    (seen): UnsentTerminalInput | null => {
      const input = unsentMobileTerminalInput(seen)
      // A lone picture left by this phone's own unfinished send, which the composer still has.
      return input?.loss === 'picture' && !input.words && isMobileNativeChatInputStale(terminal)
        ? { ...input, loss: null }
        : input
    }
  )
  if (!settled || settled === 'unreadable') {
    if (settled) {
      args.refuse()
    }
    return null
  }
  const { words } = settled
  const isKept =
    (heldText !== null && isSameTerminalText(words, heldText)) ||
    // An agent puts a message it was stopped on back on its line.
    (status?.interrupted === true && isSameTerminalText(words, status.prompt))
  if (!words || isKept) {
    return async () => {}
  }
  const [hostId = '', worktreeId = '', tabId = ''] = scopeKey.split('\0')
  const kept = holdTerminalWords(hostId, worktreeId, tabId)
  const line = async (): Promise<string | null> => {
    const seen = await read()
    return seen?.composer?.line ?? seen?.draft ?? null
  }
  if (!(await kept.keep(words))) {
    kept.stay(words)
    args.refuse()
    return null
  }
  return async (accepted) => kept.stay(accepted ? null : await line())
}

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

/** `send`, asking about or saving first what a person left in the terminal it clears. */
export function useMobileNativeChatUnsentGuard(args: {
  /** Null while nothing goes to a terminal. */
  client: RpcClient | null
  activeHandleRef: { readonly current: string | null }
  scopeKey: string | null
  readSeededLaunchDraft: () => string | null
  readAgentStatus: (() => AgentStatusEntry | null | undefined) | undefined
  onSendError: (message: string) => void
  send: Send
}): Send {
  const { client, activeHandleRef, scopeKey, send, onSendError } = args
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
    [activeHandleRef, client, onSendError, readAgentStatus, readSeededLaunchDraft, scopeKey, send]
  )
}
