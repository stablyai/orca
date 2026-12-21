import { inlineDiffText } from './task-folder-inline-diff-text'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import {
  getTaskFolderMemberDiff,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

function diffLineClass(line: string): string {
  if (line.startsWith('@@') || line.startsWith('=== ')) {
    return 'bg-muted/60 text-muted-foreground'
  }
  if (line.startsWith('+')) {
    return 'bg-(--diff-added-background) text-(--diff-added)'
  }
  if (line.startsWith('-')) {
    return 'bg-(--diff-removed-background) text-(--diff-removed)'
  }
  return 'text-muted-foreground'
}

export const TaskFolderInlineDiff = memo(function TaskFolderInlineDiff({
  route,
  root,
  filePath,
  untracked,
  openedByUser,
  onDiffPending
}: {
  route: TaskFolderSourceControlRoute
  root: string
  filePath: string
  untracked: boolean
  /** This mount is the user's click on the file or Refresh, not a re-read after a status change. */
  openedByUser: boolean
  onDiffPending?: (root: string, file: string, pending: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState<string | null>(null)
  const [attempt, retry] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const wokeAttempt = useRef<number | null>(null)
  const pendingRef = useCallback(
    (node: HTMLDivElement | null) => onDiffPending?.(root, filePath, !!node),
    [onDiffPending, root, filePath]
  )
  useEffect(() => {
    let disposed = false
    // Only the opening click's or Refresh's read, or a Retry, may start the member's stopped WSL distro (E9).
    const wakeWslDistro = (attempt > 0 || openedByUser) && wokeAttempt.current !== attempt
    wokeAttempt.current = attempt
    void getTaskFolderMemberDiff(route, {
      memberRootPath: root,
      filePath,
      untracked,
      wakeWslDistro
    }).then(
      (result) => {
        if (!disposed) {
          setText(inlineDiffText(result.diff, filePath, untracked))
        }
      },
      (error) => {
        if (!disposed) {
          setFailure(readIpcErrorDetail(error) ?? String(error))
        }
      }
    )
    return () => {
      disposed = true
    }
  }, [route, root, filePath, untracked, attempt, openedByUser])
  return (
    <div
      ref={text === null ? pendingRef : undefined}
      className="scrollbar-sleek mr-3 my-1 ml-7 max-h-64 overflow-auto rounded-md border border-border/70 bg-background font-mono text-2xs leading-4"
    >
      {failure !== null ? (
        <div className="space-y-1 px-2.5 py-2 font-sans text-muted-foreground">
          <p className="break-words">
            {/ENOENT|ENOTDIR/.test(failure)
              ? t(
                  'sourceControl.multiRepo.unavailableDiff',
                  'File or checkout unavailable. Restore it or refresh the repository list.'
                )
              : failure}
          </p>
          <Button
            variant="outline"
            size="xs-tight"
            onClick={() => {
              setFailure(null)
              retry((value) => value + 1)
            }}
          >
            {t('sourceControl.multiRepo.retryDiff', 'Retry diff')}
          </Button>
        </div>
      ) : text === null ? (
        <div className="flex items-center gap-1.5 px-2.5 py-2 text-muted-foreground">
          <LoaderCircle className="size-3 motion-safe:animate-spin" />
          {t('sourceControl.multiRepo.loadingDiff', 'Loading diff...')}
        </div>
      ) : (
        <pre className="font-mono text-2xs leading-4 whitespace-pre-wrap break-all">
          {(text || t('sourceControl.multiRepo.emptyDiff', 'No textual diff available'))
            .split('\n')
            .map((line, idx) => (
              <div key={idx} className={cn('px-2.5', diffLineClass(line))}>
                {line || ' '}
              </div>
            ))}
        </pre>
      )}
    </div>
  )
})
