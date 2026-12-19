import { memo, useEffect } from 'react'
import { useStore } from 'zustand'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { summarizeCommitFailure } from '../../../../../../shared/source-control/recovery/source-control-commit-failure'
import { summarizePushFailure } from '../../../../../../shared/source-control/recovery/source-control-push-failure'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { SourceControlErrorCard } from '../commit/recovery-notice'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import {
  recordTaskFolderResult,
  type TaskFolderError,
  type taskFolderReviewSession
} from './task-folder-review-session'

type ReviewSession = ReturnType<typeof taskFolderReviewSession>
type Action = TaskFolderError['action']

function CopyError({ text, dialog }: { text: string; dialog?: boolean }) {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(text)
  const label = t('auto.components.sidebar.AutoRenameFailedDialog.eab8b45238', 'Copy error')
  return (
    <Button
      type="button"
      size={dialog ? 'sm' : 'xs-tight'}
      variant={dialog ? 'default' : 'secondary'}
      onClick={() => void copyText()}
      aria-live="polite"
    >
      {status === 'failed' ? (
        t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
      ) : (
        <>
          {status === 'copied' ? <Check /> : <Copy />}
          <span className="grid">
            <span aria-hidden className="invisible col-start-1 row-start-1">
              {label}
            </span>
            <span className="col-start-1 row-start-1">
              {status === 'copied'
                ? t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
                : label}
            </span>
          </span>
        </>
      )}
    </Button>
  )
}

function describe({ name, message, action }: TaskFolderError) {
  const body = stripAnsiEscapeSequences(message)
    .replace(/\r\n?/g, '\n')
    .replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
    .trim()
  const summary =
    action === 'push'
      ? (body
          .split('\n')
          .find((line) => /^\s*(?:!\s*\[rejected\]|fatal:|error:)/i.test(line))
          ?.trim() ?? summarizePushFailure(body))
      : summarizeCommitFailure(body)
  return { summary: `${name}: ${summary}`, detail: `${name}\n${body || summary}` }
}

export const TaskFolderRecoveryNotice = memo(function TaskFolderRecoveryNotice({
  session,
  scope,
  members,
  anchor,
  anchorRetry
}: {
  session: ReviewSession
  scope: string
  members: readonly TaskFolderMemberCheckout[]
  anchor: string
  anchorRetry?: Action | null
}) {
  const t = useTranslate()
  const failures = useStore(session, (state) => state.actionFailures)
  useEffect(() => {
    if (anchor && anchorRetry) {
      recordTaskFolderResult(session, anchorRetry, [anchor], [])
    }
  }, [session, anchor, anchorRetry])
  return (['commit', 'push'] as const).map((action) => {
    const visible = failures.filter(
      (error) =>
        error.action === action &&
        (scope === 'all'
          ? members.some((member) => member.checkoutPath === error.root)
          : scope === error.root)
    )
    if (!visible.length) {
      return null
    }
    const messages = visible.map(describe)
    const detailText = messages.map((item) => item.detail).join('\n\n')
    return (
      <SourceControlErrorCard
        key={`${action}:${scope}`}
        id={`task-folder-${action}-error`}
        title={
          action === 'commit'
            ? t('auto.components.right.sidebar.SourceControl.011f9713fc', 'Commit blocked')
            : t(
                'auto.components.right.sidebar.SourceControl.pushRecovery.011f9713fc',
                'Push blocked'
              )
        }
        detailsTitle={
          action === 'commit'
            ? t('auto.components.right.sidebar.SourceControl.a9bf7c171a', 'Commit Failed')
            : t(
                'auto.components.right.sidebar.SourceControl.pushRecovery.a9bf7c171a',
                'Push Failed'
              )
        }
        kindLabel={null}
        hasDetails
        summary={messages.map((item) => item.summary).join('\n')}
        detailText={detailText}
        inlineAction={<CopyError text={detailText} />}
        dialogAction={<CopyError text={detailText} dialog />}
        onDismiss={() =>
          recordTaskFolderResult(
            session,
            action,
            visible.map((error) => error.root),
            []
          )
        }
      />
    )
  })
})
