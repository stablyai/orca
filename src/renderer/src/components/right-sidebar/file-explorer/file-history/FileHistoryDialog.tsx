import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useAppStore } from '@/store/index'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitCommitCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import {
  resolveGitBlameTarget,
  type GitBlameTarget
} from '@/components/editor/blame/git-blame-target'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import {
  formatGitHistoryAge,
  formatGitHistoryTimestamp
} from '../../source-control/sync/git-history-format'
import { commitDiffErrorMessage } from '../../source-control/sync/git-history-commit-compare'

const FILE_HISTORY_LIMIT = 100

type FileHistoryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: GitHistoryItem[]; hasMore: boolean }

export type FileHistoryModalData = { worktreeId: string; filePath: string; relativePath: string }

function readModalData(data: Record<string, unknown>): FileHistoryModalData | null {
  const { worktreeId, filePath, relativePath } = data
  return typeof worktreeId === 'string' &&
    typeof filePath === 'string' &&
    typeof relativePath === 'string'
    ? { worktreeId, filePath, relativePath }
    : null
}

async function openFileCommitDiff(
  target: GitBlameTarget,
  worktreeId: string,
  item: GitHistoryItem
): Promise<void> {
  const compare = await getRuntimeGitCommitCompare(target.git, item.id)
  if (compare.summary.status !== 'ready') {
    throw new Error(compare.summary.errorMessage ?? commitDiffErrorMessage())
  }
  // A rename-following log lists commits where the file had an older name.
  const entry =
    compare.entries.find((e) => e.path === target.relativePath) ??
    compare.entries.find((e) => e.oldPath === target.relativePath) ??
    (compare.entries.length === 1 ? compare.entries[0] : undefined)
  if (!entry) {
    throw new Error(commitDiffErrorMessage())
  }
  useAppStore.getState().openCommitDiff(
    worktreeId,
    target.git.worktreePath ?? '',
    entry,
    {
      commitOid: compare.summary.commitOid,
      parentOid: compare.summary.parentOid,
      compareRef: compare.summary.compareRef,
      baseRef: compare.summary.baseRef,
      subject: item.subject,
      message: item.message
    },
    detectLanguage(entry.path)
  )
}

const FileHistoryDialog = React.memo(function FileHistoryDialog() {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const isOpen = useAppStore((s) => s.activeModal === 'file-git-history')
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const data = isOpen ? readModalData(modalData) : null
  const [target, setTarget] = useState<GitBlameTarget | null>(null)
  const [state, setState] = useState<FileHistoryState>({ status: 'loading' })
  const [openingId, setOpeningId] = useState<string | null>(null)

  const worktreeId = data?.worktreeId
  const filePath = data?.filePath
  const relativePath = data?.relativePath
  useEffect(() => {
    if (!worktreeId || !filePath || !relativePath) {
      return
    }
    let current = true
    setState({ status: 'loading' })
    const resolved = resolveGitBlameTarget(useAppStore.getState(), {
      worktreeId,
      filePath,
      relativePath
    })
    setTarget(resolved)
    if (!resolved) {
      setState({
        status: 'error',
        message: translate(
          'auto.components.right.sidebar.FileHistoryDialog.notInRepo',
          'This file is not in a Git repository.'
        )
      })
      return
    }
    getRuntimeGitHistory(resolved.git, {
      refs: 'head',
      filePath: resolved.relativePath,
      limit: FILE_HISTORY_LIMIT
    })
      .then((result) => {
        if (current) {
          setState({ status: 'ready', items: result.items, hasMore: result.hasMore })
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : String(error)
          })
        }
      })
    return () => {
      current = false
    }
  }, [worktreeId, filePath, relativePath])

  const openCommit = (item: GitHistoryItem): void => {
    if (!target || !worktreeId || openingId) {
      return
    }
    setOpeningId(item.id)
    void openFileCommitDiff(target, worktreeId, item)
      .then(closeModal)
      .catch((error: unknown) => toast.error(commitDiffErrorMessage(error)))
      .finally(() => setOpeningId(null))
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.right.sidebar.FileHistoryDialog.title', 'File History')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.right.sidebar.FileHistoryDialog.description',
              'Commits that changed this file. Select one to open its diff.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
          <div className="break-all font-mono text-muted-foreground">{relativePath}</div>
        </div>
        {state.status === 'loading' ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : state.status === 'error' ? (
          <p className="text-xs text-destructive">{state.message}</p>
        ) : state.items.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {t(
              'auto.components.right.sidebar.FileHistoryDialog.empty',
              'No commits have changed this file.'
            )}
          </p>
        ) : (
          <ScrollArea className="max-h-[60vh]">
            <ul className="flex flex-col">
              {state.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="flex w-full items-start gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent disabled:opacity-60"
                    disabled={openingId !== null}
                    title={formatGitHistoryTimestamp(item.timestamp, intlLocale)}
                    onClick={() => openCommit(item)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{item.subject}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[item.author, formatGitHistoryAge(item.timestamp, intlLocale)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {openingId === item.id ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        (item.displayId ?? item.id.slice(0, 7))
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {state.hasMore ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.right.sidebar.FileHistoryDialog.truncated',
                  'Showing the latest 100 commits.'
                )}
              </p>
            ) : null}
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  )
})

export default FileHistoryDialog
