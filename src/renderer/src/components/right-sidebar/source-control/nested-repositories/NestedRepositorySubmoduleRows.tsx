import { Fragment } from 'react'
import { LoaderCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { basename, joinPath } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import {
  getSubmoduleEmptyLabel,
  getSubmoduleErrorLabel,
  getSubmoduleLoadingLabel
} from '../listing/row-layout'
import { NestedRepositoryEntryRow } from './NestedRepositoryEntryRow'
import type { NestedRepository } from './nested-repository-scan'
import type { NestedSubmoduleState } from './use-nested-repository-submodules'

/** The inner, read-only changes of one gitlink, rendered directly under its row. */
export function NestedRepositorySubmoduleRows({
  worktreeId,
  repository,
  submodulePath,
  state,
  onOpenEntry,
  onContextMenu
}: {
  worktreeId: string
  repository: NestedRepository
  submodulePath: string
  state: NestedSubmoduleState | undefined
  onOpenEntry: (repository: NestedRepository, entry: GitStatusEntry) => void
  onContextMenu: (repository: NestedRepository, entry: GitStatusEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const submoduleRepository: NestedRepository = {
    path: joinPath(repository.path, submodulePath),
    relativePath: `${repository.relativePath}/${submodulePath}`,
    displayName: basename(submodulePath),
    depth: repository.depth + 1
  }
  const placeholder = (content: React.ReactNode): React.JSX.Element => (
    <li className="flex items-center gap-1.5 py-1 pl-14 pr-2 text-2xs text-muted-foreground">
      {content}
    </li>
  )

  if (!state || state.loading) {
    return placeholder(
      <>
        <LoaderCircle className="size-3 animate-spin" />
        {getSubmoduleLoadingLabel(t)}
      </>
    )
  }
  if (state.error) {
    return placeholder(<span className="truncate">{getSubmoduleErrorLabel(t)}</span>)
  }
  if (!state.entries || state.entries.length === 0) {
    return placeholder(<span>{getSubmoduleEmptyLabel(t)}</span>)
  }
  const noopIndex = (): void => {}
  const noopDiscard = (): void => {}
  const noopResolve = (
    _repository: NestedRepository,
    _entry: GitStatusEntry,
    _resolution: ConflictResolution
  ): void => {}
  return (
    <>
      {state.entries.map((entry) => (
        <Fragment key={`submodule:${entry.area}:${entry.path}`}>
          <NestedRepositoryEntryRow
            worktreeId={worktreeId}
            repository={submoduleRepository}
            entry={entry}
            selected={false}
            readOnly
            onSelect={(_event, targetRepository, targetEntry) =>
              onOpenEntry(targetRepository, targetEntry)
            }
            onOpen={onOpenEntry}
            onIndex={noopIndex}
            onDiscard={noopDiscard}
            onResolveConflict={noopResolve}
            onContextMenu={onContextMenu}
          />
        </Fragment>
      ))}
    </>
  )
}
