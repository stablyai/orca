import { useContext, useRef } from 'react'
import {
  parseUnsentTerminalInput,
  readUnsentTerminalInput,
  type UnsentTerminalLoss
} from '#shared/agent-session/view/unsent-terminal-input'
import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { discardUnsentTitle } from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  readTerminalInputOnHost,
  saveTerminalLine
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

/** Settles a line the pane's own screen can't: asks before a picture or paste goes, about exactly
 *  what the host reads, and again when anyone typed since. Null keeps the line. */
export async function agreeToClearTerminalLine(
  read: () => ReturnType<typeof readTerminalInputOnHost>,
  ask: (loss: UnsentTerminalLoss) => Promise<boolean>
): Promise<{ words: string } | 'unreadable' | null> {
  let before = await read()
  for (;;) {
    const input = readUnsentTerminalInput(before)
    if (!input) {
      return 'unreadable'
    }
    if (!input.loss) {
      return { words: input.words }
    }
    if (!(await ask(input.loss))) {
      return null
    }
    const after = await read()
    if (
      readUnsentTerminalInput(after)?.draft === input.draft &&
      after?.composer?.typed === before?.composer?.typed
    ) {
      return { words: input.words }
    }
    before = after
  }
}

/** A send empties the agent's input line first, so what a person left there is asked about, or saved
 *  in the composer before anything is written. */
export function useNativeChatUnsentTerminalGuard(args: {
  send: NativeChatGuardedPtySend
  paneKey: string
  ptyId: string | null
  /** The composer's message, which a yes was given for. */
  draft: string
  heldText: string | undefined
  readTerminalDraft?: ReadTerminalDraft
  setNotice: (notice: string | null) => void
}): (retry?: PtyRetry) => boolean {
  const { send, paneKey, ptyId, draft, heldText, readTerminalDraft, setNotice } = args
  const confirm = useContext(ConfirmationDialogContext)
  const t = useTranslate()
  const askedRef = useRef(false)
  const mountedRef = useMountedRef()
  const notSent = (): void =>
    setNotice(t('components.native-chat.messageNotSent', 'Message not sent'))
  const guardedSend = (
    retry: PtyRetry | undefined,
    agreed: AgreedLine | null,
    onUnsettled: (shown: string | null) => void
  ): boolean =>
    send(retry, () => {
      const shown = readTerminalDraft?.({ detectEmptyFrame: true }) ?? null
      const input = shown === null ? null : parseUnsentTerminalInput(shown)
      const settled = input && !input.loss ? input : agreed?.shown === shown ? agreed : null
      if (!settled) {
        onUnsettled(shown)
        return null
      }
      const unshown = saveTerminalLine(paneKey, settled.words, heldText)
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
  const settleLine = async (retry: PtyRetry | undefined, shown: string | null): Promise<void> => {
    if (askedRef.current || !ptyId) {
      return
    }
    askedRef.current = true
    const answer = await agreeToClearTerminalLine(
      () => readTerminalInputOnHost(ptyId, paneKey),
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
  return useLatestHandler((retry) =>
    guardedSend(retry, null, (shown) => void settleLine(retry, shown))
  )
}
