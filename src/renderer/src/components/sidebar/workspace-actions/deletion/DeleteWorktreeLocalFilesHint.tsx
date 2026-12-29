// @protected-copy
import type { JSX } from 'react'
import { AlertTriangle, ChevronRight, File, Folder } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorktreeAtRiskLocalFiles } from '../../../../../../shared/worktree/removal/at-risk-local-files'
import { hasWorktreeAtRiskLocalFiles } from '../../../../../../shared/worktree/removal/at-risk-local-files'
import { DeleteWorktreeRelativePath, isDirectoryDisplayPath } from './delete-worktree-relative-path'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

export function repositoryLossLabel(files: WorktreeAtRiskLocalFiles, t: Translate): string | null {
  const count = files.repositories?.length ?? 0
  return count > 0
    ? t('settings.project.header.repoCount', '{{count}} repositories', {
        count,
        defaultValue_one: '{{count}} repository'
      })
    : null
}

export function getIgnoredFilesLossLabel(files: WorktreeAtRiskLocalFiles, t: Translate): string {
  const repositories = repositoryLossLabel(files, t)
  const count = files.count - (files.repositories?.length ?? 0)
  if (repositories && count === 0) {
    return repositories
  }
  const local = files.complete
    ? t('components.workspace.delete.localOnlyFiles.count', '{{count}} local-only files', {
        count,
        defaultValue_one: '{{count}} local-only file'
      })
    : t('components.workspace.delete.localOnlyFiles.countPlus', '{{count}}+ local-only files', {
        count
      })
  return repositories ? `${repositories} · ${local}` : local
}

export function DeleteWorktreeLocalFilesHint({
  state,
  inline = false
}: {
  state: DeleteWorktreeLocalFilesState | undefined
  inline?: boolean
}): JSX.Element | null {
  const t = useTranslate()
  if (!state) {
    return null
  }

  if (state.status !== 'complete' || !hasWorktreeAtRiskLocalFiles(state.files)) {
    const statusLabel =
      state.status === 'complete'
        ? t('components.workspace.delete.localOnlyFiles.none', 'No local-only files')
        : state.status === 'unsupported'
          ? t(
              'components.workspace.delete.localOnlyFiles.unavailable',
              'Local-only files not checked'
            )
          : t('components.workspace.delete.localOnlyFiles.checking', 'Checking local-only files…')
    return (
      <div
        className={inline ? 'text-muted-foreground' : 'mt-0.5 h-4 truncate text-muted-foreground'}
      >
        {statusLabel}
      </div>
    )
  }

  const { files } = state
  const listedPaths = files.paths ?? files.samplePaths

  if (files.count === 0 || listedPaths.length === 0) {
    const uncheckedLabel = t(
      'components.workspace.delete.localOnlyFiles.unchecked',
      'Local-only files could not be fully checked'
    )
    return (
      <div
        className={
          inline
            ? 'flex items-start gap-1.5 text-muted-foreground'
            : 'mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-muted-foreground'
        }
      >
        <AlertTriangle
          aria-hidden="true"
          className={inline ? 'mt-0.5 size-3 shrink-0' : 'size-3 shrink-0'}
        />
        <span className={inline ? 'font-medium' : 'min-w-0 truncate font-medium'}>
          {uncheckedLabel}
        </span>
      </div>
    )
  }

  const countLabel = getIgnoredFilesLossLabel(files, t)
  if (inline) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-start gap-1.5 text-muted-foreground">
          <Folder aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span>{countLabel}</span>
        </div>
        <DeleteWorktreeLocalFilesList files={files} />
      </div>
    )
  }
  const inlinePreview = files.samplePaths.join(', ')

  return (
    <Collapsible className="mt-0.5 min-w-0">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          aria-label={`${countLabel}: ${t('components.workspace.delete.localOnlyFiles.showPaths', 'Show local-only paths')}`}
          className="group flex h-4 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Folder className="size-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-muted-foreground group-hover:text-foreground">
            {countLabel}
          </span>
          {inlinePreview ? (
            <span className="flex min-w-0 shrink-[9999] items-center gap-1 text-muted-foreground group-data-[state=open]:hidden">
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <span className="min-w-0 truncate font-mono text-2xs">{inlinePreview}</span>
            </span>
          ) : null}
          <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground transition-all duration-150 group-hover:text-foreground group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent animation="height">
        <DeleteWorktreeLocalFilesDetails files={files} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export function DeleteWorktreeLocalFilesList({
  files
}: {
  files: WorktreeAtRiskLocalFiles
}): JSX.Element {
  const t = useTranslate()
  const listedPaths = files.paths ?? files.samplePaths
  const remainingPathCount = Math.max(0, files.count - listedPaths.length)
  return (
    <>
      <ul className="min-w-0 space-y-1 font-mono text-xs leading-[18px]">
        {listedPaths.map((relativePath) => {
          const EntryIcon = isDirectoryDisplayPath(relativePath) ? Folder : File
          return (
            <li key={relativePath} className="flex min-w-0 items-start gap-2">
              <EntryIcon
                aria-hidden="true"
                className="mt-[2px] size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
                <DeleteWorktreeRelativePath path={relativePath} />
                {files.repositories?.includes(relativePath) ? (
                  <span className="ml-2 font-sans text-muted-foreground">
                    {t('auto.components.sidebar.AddRepoCreateStep.11fd2a7db8', 'Git repository')}
                  </span>
                ) : null}
              </span>
            </li>
          )
        })}
      </ul>
      {remainingPathCount > 0 ? (
        <p className="mt-1.5 border-t border-border/50 pt-1 font-sans text-2xs text-muted-foreground">
          {t(
            'components.workspace.delete.localOnlyFiles.morePaths',
            'and {{count}} more local-only paths',
            {
              count: remainingPathCount,
              defaultValue_one: 'and {{count}} more local-only path'
            }
          )}
        </p>
      ) : null}
      {!files.complete ? (
        <p className="mt-1.5 border-t border-border/50 pt-1 font-sans text-2xs text-muted-foreground">
          {t(
            'components.workspace.delete.localOnlyFiles.incompleteNotice',
            'Check stopped early; more local-only files in this worktree may also be deleted.'
          )}
        </p>
      ) : null}
    </>
  )
}

export function DeleteWorktreeLocalFilesDetails({
  files
}: {
  files: WorktreeAtRiskLocalFiles
}): JSX.Element {
  const t = useTranslate()
  const listLabel = t(
    'components.workspace.delete.localOnlyFiles.listLabel',
    'Local-only files that will be deleted'
  )
  return (
    <div className="pt-1.5">
      <div
        role="region"
        aria-label={listLabel}
        tabIndex={0}
        className="scrollbar-sleek max-h-40 min-w-0 overflow-y-auto rounded-sm border border-border/60 bg-background/60 px-2.5 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <DeleteWorktreeLocalFilesList files={files} />
      </div>
    </div>
  )
}
