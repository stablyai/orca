import { useDeferredValue, useMemo } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { splitTrailingSegment } from '@/components/file-actions/file-path-cursor-tooltip'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { parseQuickOpenQueryTarget } from '#shared/quick-open/quick-open-query-target'
import { errorMessage } from '#shared/errors/error-message'
import { openQuickOpenFile } from '../../file-actions/quick-open/quick-open-file-navigation'
import { findQuickOpenMatches } from '../../file-actions/quick-open/quick-open-matches'
import { useLandingResultsChange } from './split-pane-landing-item'

const MAX_FILE_RESULTS = 8

/** Go to File's search, shown only once the user types; recent files stay in Go to File. */
export function LandingFileResults({
  groupId,
  worktreeId,
  worktreePath,
  query,
  onResultsChange
}: {
  groupId: string
  worktreeId: string
  worktreePath: string
  query: string
  onResultsChange: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const deferredQuery = useDeferredValue(query.trim())
  const parsedTarget = useMemo(() => parseQuickOpenQueryTarget(deferredQuery), [deferredQuery])
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const { files, hostSearch } = useRuntimeFileListForWorktree({
    enabled: deferredQuery !== '',
    worktreeId,
    query: parsedTarget.pathQuery,
    recentPaths: history,
    whenCapped: 'search-local-host'
  })
  const matches = useMemo(
    () =>
      deferredQuery === ''
        ? []
        : findQuickOpenMatches(
            deferredQuery,
            parsedTarget,
            files,
            history,
            () => worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath),
            hostSearch?.matches
          ).slice(0, MAX_FILE_RESULTS),
    [deferredQuery, parsedTarget, files, hostSearch?.matches, history, worktreeId, worktreePath]
  )
  useLandingResultsChange(
    matches.map(({ path }) => path),
    onResultsChange
  )
  if (matches.length === 0) {
    return null
  }
  return (
    <CommandGroup heading={t('components.tabGroup.splitPaneLanding.files', 'Files')}>
      {matches.map(({ path, target }) => {
        const { directory, filename } = splitTrailingSegment(path)
        return (
          <CommandItem
            key={path}
            value={`file:${path}`}
            selection="palette"
            onSelect={() => {
              // Why: the file check is async, so name this pane instead of whichever has focus later.
              void openQuickOpenFile(
                path,
                worktreeId,
                worktreePath,
                target,
                deferredQuery,
                undefined,
                {
                  targetGroupId: groupId
                }
              ).catch((error: unknown) => toast.error(errorMessage(error)))
            }}
          >
            <FileTypeIcon filePath={path} className="size-4 shrink-0 text-muted-foreground" />
            {/* The filename's cap excludes the icon; the directory truncates first. */}
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="min-w-0 max-w-full shrink-0 truncate">{filename}</span>
              {directory ? (
                <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                  {directory}
                </span>
              ) : null}
            </span>
          </CommandItem>
        )
      })}
    </CommandGroup>
  )
}
