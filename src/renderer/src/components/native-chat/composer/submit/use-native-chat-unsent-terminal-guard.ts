import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import {
  parseUnsentTerminalInput,
  readsAgentInputBox,
  terminalOnlyWords
} from '#shared/agent-session/view/unsent-terminal-input'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { discardUnsentTitle } from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { translate } from '@/i18n/i18n'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { useAppStore } from '@/store/index'
import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'

type PtyRetry = { text: string; imagePaths?: string[] }

/** `admitUnsent` gives the words the composer takes back, or null when the send must not go now. */
export type NativeChatGuardedPtySend = (
  retry: PtyRetry | undefined,
  admitUnsent: () => string | null
) => boolean

/** A send empties the agent's input line first, so what a person left there is asked about, or saved
 *  in the composer before anything is written. */
export function useNativeChatUnsentTerminalGuard(args: {
  send: NativeChatGuardedPtySend
  agent: string
  paneKey: string
  /** What the composer already took from that line. */
  heldText: string | undefined
  readTerminalDraft?: ReadTerminalDraft
  setNotice: (notice: string | null) => void
}): (retry?: PtyRetry) => boolean {
  const { send, agent, paneKey, heldText, readTerminalDraft, setNotice } = args
  const confirm = useContext(ConfirmationDialogContext)
  const guardedSendRef = useRef<(retry?: PtyRetry, agreed?: string) => boolean>(() => false)
  const guardedSend = useCallback(
    (retry?: PtyRetry, agreed = ''): boolean =>
      send(retry, () => {
        const draft = readTerminalDraft?.({ detectEmptyFrame: true })
        const read = parseUnsentTerminalInput(draft ?? '')
        const { words, loss, lossKey } =
          draft === null && readsAgentInputBox(agent)
            ? { ...read, loss: 'text' as const, lossKey: 'text' }
            : read
        if (loss && lossKey !== agreed) {
          void confirm?.({
            title: discardUnsentTitle(loss),
            confirmLabel: translate(
              'components.native-chat.unsentTerminal.discardAndSend',
              'Discard and send'
            ),
            confirmVariant: 'destructive',
            cancelLabel: translate('common.cancel', 'Cancel'),
            initialFocus: 'cancel'
          }).then((yes) => yes && guardedSendRef.current(retry, lossKey))
          return null
        }
        const unshown = terminalOnlyWords(
          words,
          heldText,
          useAppStore.getState().agentStatusByPaneKey.get(paneKey)
        )
        if (!appendNativeChatDraftCache(paneKey, unshown)) {
          setNotice(translate('components.native-chat.messageNotSent', 'Message not sent'))
          return null
        }
        return unshown
      }),
    [agent, confirm, heldText, paneKey, readTerminalDraft, send, setNotice]
  )
  useLayoutEffect(() => {
    guardedSendRef.current = guardedSend
  })
  return useCallback((retry) => guardedSend(retry), [guardedSend])
}
