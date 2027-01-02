import { type ReactNode, useCallback, useId, useState } from 'react'
import { flushSync } from 'react-dom'
import { Virtualizer as DiffVirtualizer } from '@pierre/diffs'
import { VirtualizerContext } from '@pierre/diffs/react'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  asGitHubFile,
  type ChangedFile,
  type ChangedFilesTarget,
  openChangedFile
} from '../review-actions/open-changed-file'
import { useChangesInlineDiffs } from '../review-actions/use-changes-inline-diffs'
import { ChangesPaneFile, PANE_FILE_ROW } from './changes-pane-file'
import { ChangesPaneToolbar, PANE_TOOLBAR } from './changes-pane-toolbar'

type ChangesPaneProps = {
  /** Names the review shown, so another one starts with its own folds and scroll. */
  reviewKey: string
  /** Null until a read settles: an unread list must not claim there are no files. */
  files: readonly ChangedFile[] | null
  error?: string | null
  onRetry: () => void
  /** Left out where a file's diff can't be read, here or in the editor. */
  target?: ChangedFilesTarget
  /** GitHub only; other providers have no Viewed box. Shows the change at once and undoes it on failure. */
  onViewedChange?: (path: string, viewed: boolean) => Promise<boolean>
  pendingViewedPaths?: ReadonlySet<string>
}

// Holding Enter or Space must not fold a file, or open its diff, again and again.
function ignoreHeldKey(event: React.KeyboardEvent): void {
  if (
    event.repeat &&
    (event.key === 'Enter' || event.key === ' ') &&
    event.target instanceof HTMLButtonElement
  ) {
    event.preventDefault()
  }
}

function useFileOpenInEditor(target: ChangedFilesTarget | undefined): string | null {
  return useAppStoreFields(
    ['activeTabTypeByWorktree', 'activeFileIdByWorktree', 'openFiles'],
    (s) => {
      const placementId = target?.placement?.placementWorkspaceId ?? target?.worktreeId
      if (!target || !placementId || s.activeTabTypeByWorktree[placementId] !== 'editor') {
        return null
      }
      const file = openFileIndex(s.openFiles).get(s.activeFileIdByWorktree[placementId] ?? '')
      const shown =
        file?.worktreeId === target.worktreeId &&
        (file.diffSource === 'branch' ||
          (file.diffSource === 'pull-request' &&
            file.pullRequestDiff?.prNumber === target.pullRequest?.prNumber))
      return shown ? file.relativePath : null
    }
  )
}

function ChangesPaneLoading(): React.JSX.Element {
  const t = useTranslate()
  const bar = 'block shrink-0 rounded bg-muted-foreground/15'
  return (
    <div
      role="status"
      aria-label={t('pullRequestSidebar.loadingChangedFiles', 'Loading changed files')}
    >
      <div
        aria-hidden="true"
        className="animate-in fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none"
      >
        <div className={PANE_TOOLBAR}>
          <span className={cn(bar, 'h-3 w-14')} />
        </div>
        {['w-2/5', 'w-1/2', 'w-1/3', 'w-2/5', 'w-1/2'].map((width, index) => (
          <div key={index} className="border-b border-border">
            <div className={PANE_FILE_ROW}>
              <span className={cn(bar, 'ml-5 size-4')} />
              <span className={cn(bar, 'h-3', width)} />
              <span className={cn(bar, 'ml-auto h-3 w-12')} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ChangesScroller({ children }: { children: ReactNode }): React.JSX.Element {
  const [diffScroller] = useState(() =>
    typeof window !== 'undefined' ? new DiffVirtualizer() : undefined
  )
  const setScroller = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        diffScroller?.setup(node)
      } else {
        diffScroller?.cleanUp()
      }
    },
    [diffScroller]
  )
  return (
    <VirtualizerContext value={diffScroller}>
      <div
        ref={setScroller}
        data-slot="changes-scroller"
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto scrollbar-sleek [overflow-anchor:auto]"
      >
        <div>{children}</div>
      </div>
    </VirtualizerContext>
  )
}

function ChangedFiles({
  files,
  boundary,
  target,
  onViewedChange,
  pendingViewedPaths
}: Omit<ChangesPaneProps, 'files'> & {
  files: readonly ChangedFile[]
  boundary: HTMLElement | null
}): React.JSX.Element {
  const listId = useId()
  // Only what the user folded or opened; every other file follows its Viewed box.
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map())
  const diffs = useChangesInlineDiffs(target)
  const openPath = useFileOpenInEditor(target)
  const isFolded = (file: ChangedFile): boolean => {
    const githubFile = asGitHubFile(file)
    return folds.get(file.path) ?? (githubFile ? isPRFileViewed(githubFile) : false)
  }
  const allFolded = files.every(isFolded)

  const sectionOf = (path: string): HTMLElement | null =>
    document.getElementById(`${listId}${path}`)
  const scrollerOf = (section: HTMLElement | null): Element | null => section?.offsetParent ?? null
  // A file folded from its stuck header keeps that header in view.
  const keepHeaderInView = (path: string): void => {
    const section = sectionOf(path)
    const scroller = scrollerOf(section)
    if (section && scroller) {
      scroller.scrollTop = Math.min(scroller.scrollTop, section.offsetTop)
    }
  }
  const fold = (path: string, folded: boolean): void => {
    if (folded) {
      keepHeaderInView(path)
    }
    setFolds((current) => new Map(current).set(path, folded))
  }
  const markViewed = (path: string, viewed: boolean): void => {
    if (viewed) {
      keepHeaderInView(path)
    }
    setFolds((current) => {
      const next = new Map(current)
      next.delete(path)
      return next
    })
    void onViewedChange?.(path, viewed)
  }
  const foldAll = (folded: boolean): void => {
    setFolds(new Map(files.map((file) => [file.path, folded])))
    scrollerOf(sectionOf(files[0].path))?.scrollTo({ top: 0 })
  }
  const jumpTo = (path: string): void => {
    // Opened first: a folded last file can't scroll to the top.
    flushSync(() => fold(path, false))
    const section = sectionOf(path)
    const scroller = scrollerOf(section)
    if (section && scroller) {
      // Rounded up: a sliver of the file above would hold the scroll position while that file still loads.
      scroller.scrollTop += Math.ceil(
        section.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      )
    }
  }
  const focusFile = (path: string): void => {
    const section = sectionOf(path)
    const name = section?.querySelector<HTMLElement>('[data-file-name]')
    ;(name ?? section?.querySelector('button'))?.focus({ preventScroll: true })
  }
  const open = target ? (file: ChangedFile): void => openChangedFile(target, file) : undefined

  return (
    <>
      <ChangesPaneToolbar
        files={files}
        boundary={boundary}
        allFolded={allFolded}
        onFoldAll={foldAll}
        onJump={jumpTo}
        onFocusFile={focusFile}
      />
      <ChangesScroller>
        {files.map((file) => (
          <ChangesPaneFile
            key={file.path}
            id={`${listId}${file.path}`}
            file={file}
            folded={isFolded(file)}
            current={file.path === openPath}
            viewedPending={pendingViewedPaths?.has(file.path) ?? false}
            onFold={fold}
            onOpen={open}
            onViewed={onViewedChange ? markViewed : undefined}
            diffs={diffs}
          />
        ))}
      </ChangesScroller>
    </>
  )
}

/** The Pull request page's Changes tab: it scrolls itself and owns the 12px page edge. */
export function ChangesPane(props: ChangesPaneProps): React.JSX.Element {
  const { reviewKey, files, error, onRetry } = props
  const t = useTranslate()
  const [pane, setPane] = useState<HTMLElement | null>(null)
  return (
    <section
      ref={setPane}
      aria-label={t('pullRequestSidebar.changes', 'Changes')}
      className="flex h-full min-h-0 flex-col text-foreground"
      onKeyDownCapture={ignoreHeldKey}
    >
      {files && files.length > 0 ? (
        <ChangedFiles key={reviewKey} {...props} files={files} boundary={pane} />
      ) : error ? (
        <div
          role="alert"
          className="flex flex-wrap gap-x-2 px-3 py-2 text-[13px] leading-5 text-muted-foreground"
        >
          <span>{t('pullRequestSidebar.couldNotLoadChanges', "Couldn't load changed files")}</span>
          <Button type="button" variant="link-quiet" size="inlineInherit" onClick={onRetry}>
            {t('common.retry', 'Retry')}
          </Button>
          <p className="w-full text-xs wrap-anywhere">{error}</p>
        </div>
      ) : files ? (
        <p className="px-3 py-2 text-[13px] leading-5 text-muted-foreground">
          {t('pullRequestSidebar.noChangedFiles', 'No changed files')}
        </p>
      ) : (
        <ChangesPaneLoading />
      )}
    </section>
  )
}
