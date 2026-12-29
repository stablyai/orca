import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { GitHubLabelColorDot } from '@/components/github/github-label-chip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  useRepoAssigneesBySlug,
  useRepoLabelsBySlug
} from '@/lib/work-items/github/useGitHubSlugMetadata'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import { getGitHubLabelColor } from '../../../../../shared/github/work-items/label-colors'
import { EmptyProjectCell, ProjectLabelChip, ProjectUserChip } from './ProjectCellValueEditors'

type RepositoryEditorProps = {
  row: GitHubProjectRow
  editable: boolean
  sourceHost?: string
  sourceTarget: RuntimeClientTarget
}

export function ProjectAssigneesCell({
  row,
  editable,
  sourceHost,
  sourceTarget,
  onEditAssignees
}: RepositoryEditorProps & {
  onEditAssignees?: (add: string[], remove: string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const assignees = row.content.assignees
  const [open, setOpen] = useState(false)
  const [owner, repo] = (row.content.repository ?? '').split('/')
  const seedKey = useMemo(
    () =>
      assignees
        .map((assignee) => assignee.login)
        .sort()
        .join(','),
    [assignees]
  )
  const metadata = useRepoAssigneesBySlug(
    open ? owner : null,
    open ? repo : null,
    seedKey ? seedKey.split(',') : [],
    sourceTarget,
    sourceHost
  )
  const content =
    assignees.length === 0
      ? null
      : assignees.map((user) => <ProjectUserChip key={user.login} user={user} />)
  if (!editable) {
    return (
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        {content}
      </div>
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('auto.components.github.project.ProjectCell.f7cdb78efb', 'Assignees')}
          className="flex h-full w-full cursor-pointer flex-wrap items-center gap-1 px-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {content ?? (
            <EmptyProjectCell
              label={t('auto.components.github.project.ProjectCell.36341ffc66', 'Assign')}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64" wheelScroll>
        <div className="popover-scroll-content scrollbar-sleek p-1">
          <RepositoryEditorState owner={owner} repo={repo} loading={metadata.loading} />
          {owner && repo && !metadata.loading
            ? metadata.data.map((user) => {
                const selected = assignees.some((assignee) => assignee.login === user.login)
                return (
                  <button
                    key={user.login}
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50"
                    onClick={() =>
                      selected
                        ? onEditAssignees?.([], [user.login])
                        : onEditAssignees?.([user.login], [])
                    }
                  >
                    <SelectionDot selected={selected} />
                    {user.avatarUrl ? (
                      <img src={user.avatarUrl} alt="" className="size-4 rounded-full" />
                    ) : null}
                    {user.login}
                  </button>
                )
              })
            : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ProjectLabelsCell({
  row,
  editable,
  sourceHost,
  sourceTarget,
  onEditLabels
}: RepositoryEditorProps & {
  onEditLabels?: (add: string[], remove: string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels = row.content.labels
  const [open, setOpen] = useState(false)
  const [owner, repo] = (row.content.repository ?? '').split('/')
  const metadata = useRepoLabelsBySlug(
    open ? owner : null,
    open ? repo : null,
    sourceTarget,
    sourceHost
  )
  const content =
    labels.length === 0
      ? null
      : labels.map((label) => <ProjectLabelChip key={label.name} label={label} />)
  if (!editable) {
    return <div className="flex flex-wrap items-center gap-1">{content}</div>
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('auto.components.github.project.ProjectCell.8ae56a88a6', 'Labels')}
          className="flex h-full w-full cursor-pointer flex-wrap items-center gap-1 px-1"
        >
          {content ?? (
            <EmptyProjectCell
              label={t('auto.components.github.project.ProjectCell.2e26a06c70', 'Add label')}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64" wheelScroll>
        <div className="popover-scroll-content scrollbar-sleek p-1">
          <RepositoryEditorState owner={owner} repo={repo} loading={metadata.loading} />
          {owner && repo && !metadata.loading && !metadata.error && metadata.data.length === 0 ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">
              {t(
                'auto.components.github.project.ProjectCell.4b5b871da8',
                'No labels in this repo.'
              )}
            </div>
          ) : null}
          {owner && repo && !metadata.loading
            ? metadata.data.map((name) => {
                const selected = labels.some((label) => label.name === name)
                return (
                  <button
                    key={name}
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50"
                    onClick={() =>
                      selected ? onEditLabels?.([], [name]) : onEditLabels?.([name], [])
                    }
                  >
                    <Check
                      className={cn('size-3 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                    />
                    <GitHubLabelColorDot color={getGitHubLabelColor(metadata.labelColors, name)} />
                    <span className="min-w-0 truncate">{name}</span>
                  </button>
                )
              })
            : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function RepositoryEditorState({
  owner,
  repo,
  loading
}: {
  owner?: string
  repo?: string
  loading: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!owner || !repo) {
    return (
      <div className="px-2 py-1 text-xs text-muted-foreground">
        {t('auto.components.github.project.ProjectCell.54cac64427', 'Row has no repo slug.')}
      </div>
    )
  }
  return loading ? (
    <div className="px-2 py-1 text-xs text-muted-foreground">
      {t('auto.components.github.project.ProjectCell.2219e945ef', 'Loading…')}
    </div>
  ) : null
}

function SelectionDot({ selected }: { selected: boolean }): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-block size-2 rounded-full',
        selected ? 'bg-primary' : 'bg-muted-foreground/40'
      )}
    />
  )
}
