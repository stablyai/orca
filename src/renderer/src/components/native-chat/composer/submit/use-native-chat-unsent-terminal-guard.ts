import { useContext, useRef } from 'react'
import { agreeToClearTerminalLine } from '#shared/agent-session/view/agree-to-clear-terminal-line'
import { parseUnsentTerminalInput } from '#shared/agent-session/view/unsent-terminal-input'
import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { discardUnsentTitle } from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  readTerminalInputOnHost,
  saveTerminalLine,
  type HeldTerminalDraft
} from '../../session/terminal/send/unsent-terminal-line'

type PtyRetry = { text: string; imagePaths?: string[] }

/** `admitUnsent` gives the words the composer takes back, or null when the send must not go now. */
export type NativeChatGuardedPtySend = (
  retry: PtyRetry | undefined,
  admitUnsent: () => string | null
) => boolean

/** What the person agreed to clear: the line as this pane showed it, and its words. */
type AgreedLine = { shown: string | null; words: string }

type Asked = {
  paneKey: string
  ptyId: string
  draft: string
  retry: PtyRetry | undefined
  shown: string | null
}

/** A send empties the agent's input line first, so what a person left there is asked about, or saved
 *  in the composer before anything is written. */
export function useNativeChatUnsentTerminalGuard(args: {
  send: NativeChatGuardedPtySend
  paneKey: string
  ptyId: string | null
  /** The composer's message, which a yes was given for. */
  draft: string
  heldDraft: HeldTerminalDraft
  readTerminalDraft?: ReadTerminalDraft
  setNotice: (notice: string | null) => void
}): (retry?: PtyRetry) => boolean {
  const { send, paneKey, ptyId, draft, heldDraft, readTerminalDraft, setNotice } = args
  const confirm = useContext(ConfirmationDialogContext)
  const t = useTranslate()
  const askedRef = useRef(false)
  const mountedRef = useMountedRef()
  const notSent = (): void =>
    setNotice(t('components.native-chat.messageNotSent', 'Message not sent'))
  const guardedSend = (
    retry: PtyRetry | undefined,
    agreed: AgreedLine | null,
    onUnsettled: () => void
  ): boolean =>
    send(retry, () => {
      const shown = readTerminalDraft?.({ detectEmptyFrame: true }) ?? null
      const input = shown === null ? null : parseUnsentTerminalInput(shown)
      const settled = input && !input.loss ? input : agreed?.shown === shown ? agreed : null
      if (!settled) {
        onUnsettled()
        return null
      }
      const unshown = saveTerminalLine(paneKey, settled.words, heldDraft)
      if (unshown === null) {
        notSent()
      }
      return unshown
    })
  const sendAgreed = useLatestHandler((asked: Asked, answer: { words: string } | 'unreadable') => {
    // Another pane, terminal or message is not what the person answered for.
    if (!mountedRef.current || asked.paneKey !== paneKey || asked.ptyId !== ptyId) {
      return
    }
    if (answer === 'unreadable' || asked.draft !== draft) {
      notSent()
    } else {
      guardedSend(asked.retry, { shown: asked.shown, words: answer.words }, notSent)
    }
  })
  const settleLine = async (retry: PtyRetry | undefined): Promise<void> => {
    if (askedRef.current || !ptyId) {
      return
    }
    askedRef.current = true
    let shown: string | null = null
    const answer = await agreeToClearTerminalLine(
      async () => {
        const read = await readTerminalInputOnHost(ptyId, paneKey)
        // The answer holds for the line as it stood at the last look, not at the first.
        shown = readTerminalDraft?.({ detectEmptyFrame: true }) ?? null
        return read
      },
      async (loss) =>
        (await confirm?.({
          title: discardUnsentTitle(loss),
          confirmLabel: t(
            'components.native-chat.unsentTerminal.discardAndSend',
            'Discard and send'
          ),
          confirmVariant: 'destructive',
          cancelLabel: t('common.cancel', 'Cancel'),
          initialFocus: 'cancel'
        })) ?? false
    ).finally(() => {
      askedRef.current = false
    })
    if (answer) {
      sendAgreed({ paneKey, ptyId, draft, retry, shown }, answer)
    }
  }
  return useLatestHandler((retry) => guardedSend(retry, null, () => void settleLine(retry)))
}
