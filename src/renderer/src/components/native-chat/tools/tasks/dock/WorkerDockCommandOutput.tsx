import { useLayoutEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** A command's log, kept at its end while it grows unless the reader scrolled up. */
export function WorkerDockCommandOutput({
  text,
  truncated
}: {
  text: string
  truncated: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const ref = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const log = ref.current
    if (log && atEnd.current) {
      log.scrollTop = log.scrollHeight
    }
  }, [text])
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {truncated ? (
        <p className="text-xs text-muted-foreground">
          {t('components.native-chat.workerDock.commandOutputEnd', 'Showing the end of the log.')}
        </p>
      ) : null}
      <pre
        ref={ref}
        tabIndex={0}
        role="region"
        aria-label={t('components.native-chat.workerDock.commandOutput', 'Output')}
        onScroll={(event) => {
          const log = event.currentTarget
          atEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight < 8
        }}
        className="max-h-72 overflow-auto scrollbar-sleek rounded-lg border border-chat-code-border bg-chat-code-surface px-2 py-1.5 font-mono text-chat-code whitespace-pre-wrap text-chat-foreground-faint [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-ring focus-visible:ring-inset"
      >
        {/* Some commands, like Windows ping, print a blank line first. */}
        {text.replace(/^(?:[ \t]*\r?\n)+/, '')}
      </pre>
    </div>
  )
}
