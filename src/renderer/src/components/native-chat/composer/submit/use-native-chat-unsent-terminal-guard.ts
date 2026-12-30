import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import {
  parseUnsentTerminalInput,
  readUnsentTerminalInput,
  type UnsentTerminalLoss
} from '#shared/agent-session/view/unsent-terminal-input'
import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { discardUnsentTitle } from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { translate } from '@/i18n/i18n'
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
  const askedRef = useRef(false)
  const guardedSend = useCallback(
    (retry?: PtyRetry, agreed?: AgreedLine): boolean =>
      send(retry, () => {
        const shown = readTerminalDraft?.({ detectEmptyFrame: true }) ?? null
        const input = shown === null ? null : parseUnsentTerminalInput(shown)
        const settled = input && !input.loss ? input : agreed?.shown === shown ? agreed : null
        if (!settled) {
          void settleLineRef.current(retry, shown)
          return null
        }
        const unshown = saveTerminalLine(paneKey, settled.words, heldText)
        if (unshown === null) {
          setNotice(translate('components.native-chat.messageNotSent', 'Message not sent'))
        }
        return unshown
      }),
    [heldText, paneKey, readTerminalDraft, send, setNotice]
  )
  const settleLine = async (retry: PtyRetry | undefined, shown: string | null): Promise<void> => {
    if (askedRef.current || !ptyId) {
      return
    }
    askedRef.current = true
    const agreed = await agreeToClearTerminalLine(
      () => readTerminalInputOnHost(ptyId, paneKey),
      async (loss) =>
        (await confirm?.({
          title: discardUnsentTitle(loss),
          confirmLabel: translate(
            'components.native-chat.unsentTerminal.discardAndSend',
            'Discard and send'
          ),
          confirmVariant: 'destructive',
          cancelLabel: translate('common.cancel', 'Cancel'),
          initialFocus: 'cancel'
        })) ?? false
    ).finally(() => {
      askedRef.current = false
    })
    const latest = latestRef.current
    // Another pane, terminal or message is not what the person answered for.
    if (!agreed || latest?.paneKey !== paneKey || latest.ptyId !== ptyId) {
      return
    }
    if (agreed === 'unreadable' || latest.draft !== draft) {
      setNotice(translate('components.native-chat.messageNotSent', 'Message not sent'))
    } else {
      latest.guardedSend(retry, { shown, words: agreed.words })
    }
  }
  const settleLineRef = useRef(settleLine)
  const latestRef = useRef<{
    paneKey: string
    ptyId: string | null
    draft: string
    guardedSend: typeof guardedSend
  } | null>(null)
  useLayoutEffect(() => {
    settleLineRef.current = settleLine
    latestRef.current = { paneKey, ptyId, draft, guardedSend }
    return () => {
      latestRef.current = null
    }
  })
  return useCallback((retry) => guardedSend(retry), [guardedSend])
}
