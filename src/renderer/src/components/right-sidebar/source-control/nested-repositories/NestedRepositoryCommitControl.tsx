import { useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { runWithFinally } from '@/lib/run-with-finally'
import { CommitMessageComposer } from '../commit/commit-message-composer'
import {
  readNestedRepositoryCommitDraft,
  writeNestedRepositoryCommitDraft
} from './nested-repository-commit-drafts'

export type NestedCommitMessageGenerationResult =
  | { success: true; message: string; agentLabel?: string }
  | { success: false; error: string; canceled?: boolean }

/** Commit staged changes in one nested repository without leaving the panel. */
export function NestedRepositoryCommitControl({
  worktreeId,
  repositoryPath,
  stagedCount,
  canPush,
  onCommit,
  onPush,
  onGenerate,
  onCancelGenerate
}: {
  worktreeId: string
  repositoryPath: string
  stagedCount: number
  /** A detached HEAD cannot publish a branch. */
  canPush: boolean
  onCommit: (
    repositoryPath: string,
    message: string
  ) => Promise<{ success: boolean; error?: string }>
  onPush: (repositoryPath: string) => Promise<void>
  onGenerate: (repositoryPath: string) => Promise<NestedCommitMessageGenerationResult>
  onCancelGenerate: (repositoryPath: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState(() =>
    readNestedRepositoryCommitDraft(worktreeId, repositoryPath)
  )
  const [isCommitting, setIsCommitting] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const messageRef = useRef(message)
  const trimmed = message.trim()

  const updateMessage = (value: string): void => {
    messageRef.current = value
    setMessage(value)
    writeNestedRepositoryCommitDraft(worktreeId, repositoryPath, value)
  }

  const generate = async (): Promise<void> => {
    if (isGenerating || isCommitting || stagedCount === 0) {
      return
    }
    setIsGenerating(true)
    const messageAtStart = messageRef.current
    await runWithFinally(
      async () => {
        try {
          const result = await onGenerate(repositoryPath)
          if (!result.success) {
            if (!result.canceled) {
              toast.error(result.error)
            }
            return
          }
          // A message the user typed while generation ran wins over the generated one.
          if (messageRef.current === messageAtStart) {
            updateMessage(result.message)
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error))
        }
      },
      () => setIsGenerating(false)
    )
  }

  const cancelGenerate = (): void => {
    void onCancelGenerate(repositoryPath).catch(() => {})
  }

  const pushAfterCommit = async (): Promise<void> => {
    try {
      await onPush(repositoryPath)
      toast.success(
        t(
          'auto.components.right.sidebar.SourceControl.nestedRepositoryCommittedAndPushed',
          'Committed and pushed.'
        )
      )
    } catch (error) {
      // The commit already landed, so never leave the message in place for a second commit.
      setOpen(false)
      toast.error(
        t(
          'auto.components.right.sidebar.SourceControl.nestedRepositoryPushFailed',
          'Committed, but push failed.'
        ),
        { description: error instanceof Error ? error.message : String(error) }
      )
    }
  }

  const commit = async (andPush: boolean): Promise<void> => {
    if (!trimmed || isCommitting || isGenerating) {
      return
    }
    setIsCommitting(true)
    await runWithFinally(
      async () => {
        try {
          const result = await onCommit(repositoryPath, trimmed)
          if (!result.success) {
            toast.error(
              result.error ??
                t(
                  'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitFailed',
                  'Commit failed.'
                )
            )
            return
          }
          updateMessage('')
          setOpen(false)
          if (andPush) {
            await pushAfterCommit()
            return
          }
          toast.success(
            t('auto.components.right.sidebar.SourceControl.nestedRepositoryCommitted', 'Committed.')
          )
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error))
        }
      },
      () => setIsCommitting(false)
    )
  }

  return (
    <Popover open={open} onOpenChange={(next) => !isCommitting && setOpen(next)}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" className="shrink-0">
          {t('auto.components.right.sidebar.SourceControl.nestedRepositoryCommit', 'Commit')}
          <span className="ml-1 text-2xs tabular-nums text-muted-foreground">{stagedCount}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={4} className="w-72">
        <CommitMessageComposer
          rows={3}
          commitMessage={message}
          disabled={isCommitting}
          onCommitMessageChange={updateMessage}
          describedBy=""
          showGenerate={stagedCount > 0}
          isGenerating={isGenerating}
          onCancelGenerate={cancelGenerate}
          isGenerateDisabled={isCommitting}
          onGenerate={() => void generate()}
          generateTooltip={t(
            'auto.components.right.sidebar.SourceControl.nestedRepositoryGenerateCommitMessage',
            'Generate commit message with AI'
          )}
        />
        <div className="mt-2 flex items-center justify-end gap-1">
          <Button variant="ghost" size="xs" disabled={isCommitting} onClick={() => setOpen(false)}>
            {t(
              'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitCancel',
              'Cancel'
            )}
          </Button>
          {canPush && (
            <Button
              variant="secondary"
              size="xs"
              disabled={!trimmed || isCommitting || isGenerating}
              onClick={() => void commit(true)}
            >
              {isCommitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              {t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitAndPush',
                'Commit & Push'
              )}
            </Button>
          )}
          <Button
            size="xs"
            disabled={!trimmed || isCommitting || isGenerating}
            onClick={() => void commit(false)}
          >
            {isCommitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('auto.components.right.sidebar.SourceControl.nestedRepositoryCommit', 'Commit')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
