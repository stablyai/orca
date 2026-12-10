import { Minus, Plus } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { basename, dirname } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { ActionButton } from '../listing/action-button'
import { SOURCE_CONTROL_ROW_ACTION_OVERLAY_CLASS } from '../listing/row-layout'
import type { NestedRepository } from './use-nested-repositories'

/** One changed file of a nested repository: open its diff, or stage/unstage it in place. */
export function NestedRepositoryEntryRow({
  repository,
  entry,
  onOpen,
  onIndex
}: {
  repository: NestedRepository
  entry: GitStatusEntry
  onOpen: (repository: NestedRepository, entry: GitStatusEntry) => void
  onIndex: (
    repositoryPath: string,
    filePaths: readonly string[],
    action: NestedRepositoryIndexAction
  ) => void
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const parentDir = dirname(entry.path)
  const directory = parentDir === '.' ? '' : parentDir
  const isStaged = entry.area === 'staged'
  return (
    <li className="group relative">
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pl-7 pr-2 text-left hover:bg-accent group-hover:pr-16"
        title={`${repository.relativePath}/${entry.path}`}
        onClick={() => onOpen(repository, entry)}
      >
        <FileTypeIcon
          filePath={entry.path}
          className="size-3.5 shrink-0"
          style={{ color: STATUS_COLORS[entry.status] }}
        />
        <span className="max-w-[70%] truncate text-xs text-foreground">{basename(entry.path)}</span>
        {directory && <span className="truncate text-2xs text-muted-foreground">{directory}</span>}
        {isStaged && (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('auto.components.right.sidebar.SourceControl.nestedRepositoryStaged', 'Staged')}
          </span>
        )}
        <span
          className="ml-auto w-4 shrink-0 text-center text-2xs font-bold"
          style={{ color: STATUS_COLORS[entry.status] }}
        >
          {STATUS_LABELS[entry.status]}
        </span>
      </button>
      <div className={SOURCE_CONTROL_ROW_ACTION_OVERLAY_CLASS}>
        {isStaged ? (
          <ActionButton
            icon={Minus}
            title={t(
              'auto.components.right.sidebar.SourceControl.nestedRepositoryUnstage',
              'Unstage'
            )}
            onClick={() => onIndex(repository.path, [entry.path], 'unstage')}
          />
        ) : (
          <ActionButton
            icon={Plus}
            title={t('auto.components.right.sidebar.SourceControl.nestedRepositoryStage', 'Stage')}
            onClick={() => onIndex(repository.path, [entry.path], 'stage')}
          />
        )}
      </div>
    </li>
  )
}
