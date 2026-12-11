import { Loader2, Play, Quote, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import {
  startCodeBlockRun,
  useCodeBlockRun
} from '@/components/worktree-floating-panel/run/worktree-floating-panel-code-runs'
import { formatShellRunForChat } from '../../../../../../shared/native-chat/transcript/runnable-shell-block'
import { appendQuoteToChatDraft } from '../../drafts/native-chat-selection-quote-draft'
import { requestNativeChatComposerFocus } from '../../composer/focus/native-chat-composer-focus-intent'
import type { NativeChatCodeRunTarget } from './native-chat-code-run-target'

const ACTION_CLASS =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** A shell block's run in the workspace's floating panel: run, its progress, then its exit code
 *  and the output offered to the chat's draft (never sent on its own). */
export function NativeChatCodeRunControls({
  blockKey,
  command,
  target
}: {
  blockKey: string
  command: string
  target: NativeChatCodeRunTarget
}): React.JSX.Element {
  const t = useTranslate()
  // Per chat as well as per block: a fork can carry the same message ids as its source.
  const runKey = `${target.draftScopeKey}:${blockKey}`
  const run = useCodeBlockRun(runKey)
  if (run?.status === 'running') {
    const label = t('components.native-chat.codeRunRunning', 'Running in floating panel')
    const stopLabel = t('components.native-chat.codeRunStopWaiting', 'Stop waiting for output')
    return (
      <>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={ACTION_CLASS}
          onClick={() =>
            useAppStore.getState().setWorktreeFloatingPanelOpen(target.worktreeId, true)
          }
        >
          <Loader2 className="size-3.5 animate-spin" />
        </button>
        <button
          type="button"
          aria-label={stopLabel}
          title={stopLabel}
          className={ACTION_CLASS}
          onClick={run.cancel}
        >
          <X className="size-3.5" />
        </button>
      </>
    )
  }
  const runLabel = run
    ? t('components.native-chat.codeRunAgain', 'Run again in floating panel')
    : t('components.native-chat.codeRun', 'Run in floating panel')
  const addLabel = t('components.native-chat.codeRunAddOutput', 'Add output to chat')
  return (
    <>
      {run ? (
        <>
          <span
            data-native-chat-find-skip
            className={cn(
              'px-1 font-sans text-xs tabular-nums',
              run.result.exitCode === 0 ? 'text-chat-foreground-faint' : 'text-destructive'
            )}
          >
            {t('components.native-chat.codeRunExit', 'Exit {{code}}', {
              code: run.result.exitCode ?? '?'
            })}
          </span>
          <button
            type="button"
            aria-label={addLabel}
            title={addLabel}
            className={ACTION_CLASS}
            onClick={() => {
              appendQuoteToChatDraft(
                target.draftScopeKey,
                formatShellRunForChat(command, run.result)
              )
              requestNativeChatComposerFocus(target.composerTabId, { revealDraft: true })
            }}
          >
            <Quote className="size-3.5" />
          </button>
        </>
      ) : null}
      <button
        type="button"
        aria-label={runLabel}
        title={runLabel}
        className={ACTION_CLASS}
        onClick={() => startCodeBlockRun(runKey, target.worktreeId, command)}
      >
        <Play className="size-3.5" />
      </button>
    </>
  )
}
