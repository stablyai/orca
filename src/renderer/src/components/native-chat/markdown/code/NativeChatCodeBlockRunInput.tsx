import React, { useState } from 'react'
import { Keyboard } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  CODE_BLOCK_RUN_INPUT_MAYBE_SENT,
  type CodeBlockRunInput
} from '../../../../../../shared/code-block-terminal-run'

const ACTION_CLASS =
  'flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-sans text-xs text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Answers a running block's prompt. With its terminal shown, Interact hands that the keyboard;
 *  an older host gets a reply line instead: Enter sends the line. Stop sends Ctrl+C.
 *  Once the run ended (`input` null), only an unsent line and a refusal stay, read-only. */
export function NativeChatCodeBlockRunInput({
  input,
  onInteract
}: {
  input: CodeBlockRunInput | null
  onInteract: (() => void) | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const [line, setLine] = useState('')
  const [sending, setSending] = useState(false)
  // What the terminal did not take, or may have taken in part; the reply stays in the box either way.
  const [refused, setRefused] = useState<'reply' | 'replyMaybeSent' | 'stop' | null>(null)
  const send = (): void => {
    if (sending || !input) {
      return
    }
    setSending(true)
    setRefused(null)
    void input
      .send(line)
      .then(() => setLine(''))
      .catch((error: unknown) =>
        setRefused(
          error instanceof Error && error.message === CODE_BLOCK_RUN_INPUT_MAYBE_SENT
            ? 'replyMaybeSent'
            : 'reply'
        )
      )
      .finally(() => setSending(false))
  }
  const stop = (): void => {
    setRefused(null)
    void input?.interrupt().catch(() => setRefused('stop'))
  }
  if (!input && !line && !refused) {
    return null
  }
  return (
    <div className="mt-1.5 flex items-center gap-2">
      {!input && !line ? (
        <span className="flex-1" />
      ) : onInteract ? (
        <>
          <span className="flex-1" />
          <button type="button" onClick={onInteract} className={ACTION_CLASS}>
            <Keyboard className="size-3.5" />
            {t('components.native-chat.runInteract', 'Interact')}
          </button>
        </>
      ) : (
        <input
          type="text"
          value={line}
          disabled={sending}
          readOnly={!input}
          onChange={(event) => setLine(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          aria-label={t('components.native-chat.runReplyLabel', 'Reply to the command')}
          placeholder={t(
            'components.native-chat.runReplyPlaceholder',
            'Type a reply, Enter to send'
          )}
          className="min-w-0 flex-1 rounded-md border border-chat-code-border bg-transparent px-2 py-1 font-mono text-chat-code text-chat-code-foreground placeholder:text-chat-foreground-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      {refused ? (
        <span role="status" className="shrink-0 font-sans text-xs text-destructive">
          {refused === 'reply'
            ? t('components.native-chat.runReplyRefused', 'The terminal did not take the reply')
            : refused === 'replyMaybeSent'
              ? t(
                  'components.native-chat.runReplyMaybeSent',
                  'The reply may already have reached the command'
                )
              : t('components.native-chat.runStopRefused', 'The terminal did not take Stop')}
        </span>
      ) : null}
      {input ? (
        <button type="button" onClick={stop} className={ACTION_CLASS}>
          {t('components.native-chat.runStop', 'Stop')}
        </button>
      ) : null}
    </div>
  )
}
