import { useDeferredValue, useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { splitTrailingSegment } from '@/components/file-actions/file-path-cursor-tooltip'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import {
  parseQuickOpenQueryTarget,
  preferListedQuickOpenTarget
} from '../../../../../shared/quick-open/quick-open-query-target'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { openQuickOpenFile } from '../../file-actions/quick-open/quick-open-file-navigation'
import { rankQuickOpenFilesWithHistory } from '../../file-actions/quick-open/quick-open-history-ranking'
import { useLandingResultsChange } from './split-pane-landing-item'

const MAX_FILE_RESULTS = 8

/** Go to File's search, shown only once the user types; recent files stay in Go to File. */
export function LandingFileResults({
  worktreeId,
  worktreePath,
  targetGroupId,
  isCurrent,
  onPicked,
  query,
  onResultsChange
}: {
  worktreeId: string
  worktreePath: string
  targetGroupId?: string
  isCurrent?: () => boolean
  onPicked?: (mountedEditorTabId?: string) => void
  query: string
  onResultsChange: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const deferredQuery = useDeferredValue(query.trim())
  const parsedTarget = useMemo(() => parseQuickOpenQueryTarget(deferredQuery), [deferredQuery])
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const { files } = useRuntimeFileListForWorktree({
    enabled: deferredQuery !== '',
    worktreeId,
    query: parsedTarget.pathQuery,
    recentPaths: history
  })
  const target = useMemo(
    () => preferListedQuickOpenTarget(deferredQuery, parsedTarget, files),
    [deferredQuery, parsedTarget, files]
  )
  const matches = useMemo(
    () =>
      deferredQuery === ''
        ? []
        : rankQuickOpenFilesWithHistory(target.pathQuery, files, history, () =>
            worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
          ).slice(0, MAX_FILE_RESULTS),
    [deferredQuery, target.pathQuery, files, history, worktreeId, worktreePath]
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
      {matches.map(({ path }) => {
        const { directory, filename } = splitTrailingSegment(path)
        return (
          <CommandItem
            key={path}
            value={`file:${path}`}
            selection="palette"
            onSelect={() => {
              const tabIdBefore = useAppStore
                .getState()
                .groupsByWorktree[worktreeId]?.find(
                  (group) => group.id === targetGroupId
                )?.activeTabId
              void openQuickOpenFile(
                path,
                worktreeId,
                worktreePath,
                target,
                deferredQuery,
                () => {
                  if (isCurrent?.() === false) {
                    throw new Error('Chooser selection was cancelled.')
                  }
                },
                targetGroupId
              )
                .then((fileId) => {
                  if (!fileId || !onPicked) {
                    return
                  }
                  const active = appStoreActions.getActiveTab(worktreeId)
                  if (active?.entityId === fileId && active.groupId === targetGroupId) {
                    onPicked(active.id === tabIdBefore ? active.id : undefined)
                  }
                })
                .catch((error: unknown) => {
                  if (isCurrent?.() !== false) {
                    toast.error(errorMessage(error))
                  }
                })
            }}
          >
            <FileTypeIcon filePath={path} className="size-4 text-muted-foreground" />
            <span className="min-w-0 max-w-full shrink-0 truncate">{filename}</span>
            {directory ? (
              <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                {directory}
              </span>
            ) : null}
          </CommandItem>
        )
      })}
    </CommandGroup>
  )
}
