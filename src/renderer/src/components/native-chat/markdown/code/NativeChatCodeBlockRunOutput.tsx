import React from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  CODE_BLOCK_RUN_TOO_LONG,
  type CodeBlockRunState
} from '../../../../../../shared/code-block-terminal-run'
import { codeBlockRunOutputSegments } from '../../../../../../shared/code-block-run-output-links'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { NativeChatCodeBlockRunInput } from './NativeChatCodeBlockRunInput'
import { AgentTerminalPreview } from '../../../dashboard/terminal-preview/AgentTerminalPreview'

/** The output's web links open like the chat's other links; the rest stays plain text. */
function RunOutputText({ output }: { output: string }): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  const segments = React.useMemo(() => codeBlockRunOutputSegments(output), [output])
  return (
    <>
      {segments.map((segment) =>
        segment.url ? (
          <a
            key={segment.start}
            href={segment.url}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
            onClick={(event) => {
              event.stopPropagation()
              onLinkClick?.(event, segment.url)
            }}
          >
            {segment.text}
          </a>
        ) : (
          <React.Fragment key={segment.start}>{segment.text}</React.Fragment>
        )
      )}
    </>
  )
}

const TERMINAL_KEY_EVENTS = ['keydown', 'keyup', 'keypress'] as const

/** Keys typed into the run's terminal stop there: the chat's own shortcuts never see them. */
function useTerminalKeysStayInside(): React.RefCallback<HTMLDivElement> {
  return React.useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return
    }
    const stop = (event: Event): void => event.stopPropagation()
    for (const type of TERMINAL_KEY_EVENTS) {
      node.addEventListener(type, stop)
    }
    return () => {
      for (const type of TERMINAL_KEY_EVENTS) {
        node.removeEventListener(type, stop)
      }
    }
  }, [])
}

/** A Play run's output, under its code block. */
export function NativeChatCodeBlockRunOutput({
  state,
  hidden,
  onToggleHidden,
  ptyId
}: {
  state: CodeBlockRunState
  /** Folded to its status line; the run and its output are kept. */
  hidden: boolean
  onToggleHidden: () => void
  /** The live run's PTY as this window reaches it; null (a local host that didn't report it) leaves the reply line. */
  ptyId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const [focusRequest, setFocusRequest] = React.useState(0)
  const [opened, setOpened] = React.useState(false)
  const live = state.status === 'running' && ptyId !== null
  const keysStayInside = useTerminalKeysStayInside()
  const waiting = state.status === 'running' && state.waiting === true
  const input = state.status === 'running' ? state.input : undefined
  // Once shown, the reply row stays mounted past the run's end, so an unsent line or refusal stays.
  const [replyShown, setReplyShown] = React.useState(false)
  if (input && !replyShown) {
    setReplyShown(true)
  }
  // The terminal opens at a prompt or on Interact and stays until the run ends; plain runs keep the text.
  if (live && waiting && !opened) {
    setOpened(true)
  } else if (!live && (opened || focusRequest > 0)) {
    // A finished run's Interact must not focus the next run's terminal when it opens itself.
    setOpened(false)
    setFocusRequest(0)
  } else if (hidden && focusRequest > 0) {
    // Folding unmounts the terminal; unfolding must not replay an Interact the user already left.
    setFocusRequest(0)
  }
  const showTerminal = live && opened && !hidden
  const interact = (): void => {
    setOpened(true)
    setFocusRequest((count) => count + 1)
  }
  const status =
    state.status === 'running'
      ? waiting
        ? t('components.native-chat.runWaiting', 'Waiting for input')
        : t('components.native-chat.runRunning', 'Running…')
      : state.status === 'done'
        ? t('components.native-chat.runExited', 'Exit {{code}}', { code: state.exitCode })
        : state.reason === 'timeout'
          ? t('components.native-chat.runTimedOut', 'Stopped after running too long')
          : state.reason === 'closed'
            ? t('components.native-chat.runClosed', 'The terminal closed before it finished')
            : state.message === CODE_BLOCK_RUN_TOO_LONG
              ? t(
                  'components.native-chat.runTooLong',
                  'This block is too long to run here; copy it into a terminal'
                )
              : (state.message ?? t('components.native-chat.runFailed', 'Could not run it'))
  const failed = state.status === 'failed' || (state.status === 'done' && state.exitCode !== 0)
  const toggleLabel = hidden
    ? t('components.native-chat.runShowOutput', 'Show output')
    : t('components.native-chat.runHideOutput', 'Hide output')
  const Chevron = hidden ? ChevronRight : ChevronDown
  return (
    <div className="border-t border-chat-code-border px-3.5 py-2" aria-live="polite">
      {showTerminal ? (
        // The run's own PTY: every key typed here, paste too, reaches it until it exits; a click outside leaves.
        <div ref={keysStayInside} data-native-chat-code-run-terminal>
          <AgentTerminalPreview
            ptyId={ptyId}
            autoFocus={false}
            focusRequest={focusRequest}
            className="mb-1 h-56 rounded-md"
          />
        </div>
      ) : state.output && !hidden ? (
        <pre
          className="scrollbar-sleek m-0 max-h-80 overflow-auto font-mono text-chat-code text-chat-foreground-faint"
          // A click into a live run's output (not a selection) opens its terminal, as Interact does.
          onClick={() => {
            if (live && window.getSelection()?.isCollapsed !== false) {
              interact()
            }
          }}
        >
          <RunOutputText output={state.output} />
        </pre>
      ) : null}
      <div
        className={cn(
          'flex items-center gap-1 font-sans text-xs text-chat-foreground-faint',
          !hidden && state.output && !showTerminal && 'mt-1'
        )}
      >
        <button
          type="button"
          onClick={onToggleHidden}
          aria-expanded={!hidden}
          aria-label={toggleLabel}
          title={toggleLabel}
          className="-ml-1 flex size-5 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Chevron className="size-3.5" />
        </button>
        <span
          className={cn(failed && 'text-destructive', waiting && 'text-chat-foreground-strong')}
        >
          {status}
        </span>
      </div>
      {/* Hidden, not unmounted, while folded: a reply being typed survives the fold. */}
      {replyShown ? (
        <div className={cn(hidden && 'hidden')}>
          <NativeChatCodeBlockRunInput input={input ?? null} onInteract={live ? interact : null} />
        </div>
      ) : null}
    </div>
  )
}
