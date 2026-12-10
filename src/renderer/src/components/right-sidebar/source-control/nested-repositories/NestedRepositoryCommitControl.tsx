import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

/** Commit staged changes in one nested repository without leaving the panel. */
export function NestedRepositoryCommitControl({
  repositoryPath,
  stagedCount,
  onCommit
}: {
  repositoryPath: string
  stagedCount: number
  onCommit: (
    repositoryPath: string,
    message: string
  ) => Promise<{ success: boolean; error?: string }>
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [isCommitting, setIsCommitting] = useState(false)
  const trimmed = message.trim()
  const commit = async (): Promise<void> => {
    if (!trimmed || isCommitting) {
      return
    }
    setIsCommitting(true)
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
      setMessage('')
      setOpen(false)
      toast.success(
        t('auto.components.right.sidebar.SourceControl.nestedRepositoryCommitted', 'Committed.')
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setIsCommitting(false)
    }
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
        <Textarea
          value={message}
          autoFocus
          rows={3}
          disabled={isCommitting}
          placeholder={t(
            'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitMessage',
            'Commit message'
          )}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void commit()
            }
          }}
        />
        <div className="mt-2 flex items-center justify-end gap-1">
          <Button variant="ghost" size="xs" disabled={isCommitting} onClick={() => setOpen(false)}>
            {t(
              'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitCancel',
              'Cancel'
            )}
          </Button>
          <Button size="xs" disabled={!trimmed || isCommitting} onClick={() => void commit()}>
            {isCommitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('auto.components.right.sidebar.SourceControl.nestedRepositoryCommit', 'Commit')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
