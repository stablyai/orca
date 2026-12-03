import React, { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  findProjectGroupOnHost,
  officeProjectChoices,
  officeTaskGroupChoices,
  projectWorktreeHost,
  officeWorkspaceChoices
} from './office-runs-in'
import type { RunsInDraft } from './office-runs-in-draft'

const NEW = '__new__'
const ADD_PROJECT = '__add_project__'
const UNCHANGED = '__unchanged__'
const NONE = '__none__'

type Option = { value: string; label: string }

/** One Runs in level: an existing choice, or "New…" with the new one's name typed beside it. */
function RunsInRow({
  label,
  value,
  options,
  newLabel,
  newName,
  newPlaceholder,
  placeholder,
  disabled,
  onSelect,
  onNewName
}: {
  label: string
  value: string
  options: readonly Option[]
  newLabel: string
  newName: string | null
  newPlaceholder: string
  placeholder?: string
  disabled?: boolean
  onSelect: (value: string) => void
  onNewName: (name: string) => void
}): React.JSX.Element {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        <Select value={value} disabled={disabled} onValueChange={(next) => next && onSelect(next)}>
          <SelectTrigger
            size="sm"
            aria-label={label}
            className={newName === null ? 'w-full' : 'w-40 shrink-0'}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
            {options.length > 0 ? <SelectSeparator /> : null}
            <SelectItem value={NEW}>{newLabel}</SelectItem>
          </SelectContent>
        </Select>
        {newName !== null ? (
          <Input
            autoFocus
            className="h-8 min-w-0 flex-1"
            value={newName}
            placeholder={newPlaceholder}
            aria-label={newPlaceholder}
            onChange={(event) => onNewName(event.target.value)}
          />
        ) : null}
      </div>
    </>
  )
}

/** Runs in: project group, project, workspace and task group — each one existing or new. */
export function OfficeRunsInFields({
  value,
  onChange
}: {
  value: RunsInDraft
  onChange: (next: RunsInDraft) => void
}): React.JSX.Element {
  const t = useTranslate()
  const catalog = useAppStore(
    useShallow((s) => ({
      repos: s.repos,
      projectGroups: s.projectGroups,
      worktreesByRepo: selectWorktreesByRepo(s),
      agentTaskGroupsByWorkspace: s.agentTaskGroupsByWorkspace
    }))
  )
  const workspaceId = value.workspace.kind === 'existing' ? value.workspace.id : ''
  const { projects, workspaces, groups, projectGroups, currentGroupName } = useMemo(() => {
    const repo = catalog.repos.find((candidate) => candidate.id === value.repoId)
    const hostId = repo ? getRepoExecutionHostId(repo) : null
    return {
      projects: officeProjectChoices(catalog),
      workspaces: value.repoId ? officeWorkspaceChoices(catalog, value.repoId) : [],
      groups: workspaceId
        ? officeTaskGroupChoices(
            catalog,
            workspaceId,
            projectWorktreeHost(catalog, value.repoId, workspaceId)
          )
        : [],
      // A project joins only groups saved on its own computer.
      projectGroups: catalog.projectGroups.filter(
        (group) => hostId === null || getRepoExecutionHostId(group) === hostId
      ),
      currentGroupName:
        findProjectGroupOnHost(catalog.projectGroups, repo?.projectGroupId, repo)?.name ?? null
    }
  }, [catalog, value.repoId, workspaceId])

  /** A chosen project group stays only if the newly picked project can join it (same computer). */
  const projectGroupFor = (repoId: string): RunsInDraft['projectGroup'] => {
    const chosen = value.projectGroup
    if (chosen.kind !== 'existing') {
      return chosen
    }
    const repo = useAppStore.getState().repos.find((candidate) => candidate.id === repoId)
    return findProjectGroupOnHost(catalog.projectGroups, chosen.id, repo)
      ? chosen
      : { kind: 'unchanged' }
  }

  const addProject = async (): Promise<void> => {
    const repo = await useAppStore.getState().addRepo()
    if (repo) {
      onChange({
        ...value,
        projectGroup: projectGroupFor(repo.id),
        repoId: repo.id,
        workspace: { kind: 'existing', id: '' },
        taskGroup: { kind: 'none' }
      })
    }
  }

  const name = (level: { kind: string; name?: string }): string | null =>
    level.kind === 'new' ? (level.name ?? '') : null

  return (
    <div className="space-y-1">
      <Label variant="dialog-field">{t('office.panel.runsIn', 'Runs in')}</Label>
      <div className="grid grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-2 text-sm">
        <RunsInRow
          label={t('office.runsIn.projectGroup', 'Project group')}
          value={
            value.projectGroup.kind === 'existing'
              ? value.projectGroup.id
              : value.projectGroup.kind === 'new'
                ? NEW
                : UNCHANGED
          }
          options={[
            {
              value: UNCHANGED,
              label: currentGroupName
                ? t('office.runsIn.keepGroup', 'Keep in {{group}}', { group: currentGroupName })
                : t('office.runsIn.noProjectGroup', 'No project group')
            },
            ...projectGroups.map((group) => ({ value: group.id, label: group.name }))
          ]}
          newLabel={t('office.runsIn.newProjectGroup', 'New project group…')}
          newName={name(value.projectGroup)}
          newPlaceholder={t('office.runsIn.projectGroupName', 'Project group name')}
          onSelect={(next) =>
            onChange({
              ...value,
              projectGroup:
                next === NEW
                  ? { kind: 'new', name: '' }
                  : next === UNCHANGED
                    ? { kind: 'unchanged' }
                    : { kind: 'existing', id: next }
            })
          }
          onNewName={(next) => onChange({ ...value, projectGroup: { kind: 'new', name: next } })}
        />

        <span className="text-muted-foreground">{t('office.runsIn.project', 'Project')}</span>
        <Select
          value={value.repoId}
          onValueChange={(next) => {
            if (next === ADD_PROJECT) {
              void addProject()
            } else if (next) {
              const first = officeWorkspaceChoices(catalog, next)[0]?.worktreeId ?? ''
              onChange({
                ...value,
                projectGroup: projectGroupFor(next),
                repoId: next,
                workspace: { kind: 'existing', id: first },
                taskGroup: { kind: 'none' }
              })
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={t('office.runsIn.project', 'Project')}
          >
            <SelectValue placeholder={t('office.runsIn.chooseProject', 'Choose a project')} />
          </SelectTrigger>
          <SelectContent>
            {projects.map((project) => (
              <SelectItem key={project.repoId} value={project.repoId}>
                {project.name}
              </SelectItem>
            ))}
            {projects.length > 0 ? <SelectSeparator /> : null}
            <SelectItem value={ADD_PROJECT}>
              {t('office.runsIn.addProject', 'Add project…')}
            </SelectItem>
          </SelectContent>
        </Select>

        <RunsInRow
          label={t('office.runsIn.workspace', 'Workspace')}
          value={value.workspace.kind === 'new' ? NEW : value.workspace.id}
          options={workspaces.map((workspace) => ({
            value: workspace.worktreeId,
            label: workspace.label
          }))}
          placeholder={t('office.runsIn.chooseWorkspace', 'Choose a workspace')}
          disabled={!value.repoId}
          newLabel={t('office.runsIn.newWorktree', 'New worktree…')}
          newName={name(value.workspace)}
          newPlaceholder={t('office.runsIn.worktreeName', 'Worktree name')}
          onSelect={(next) =>
            onChange({
              ...value,
              workspace: next === NEW ? { kind: 'new', name: '' } : { kind: 'existing', id: next },
              // A different workspace has its own task groups; a new one can still be named here.
              taskGroup: value.taskGroup.kind === 'new' ? value.taskGroup : { kind: 'none' }
            })
          }
          onNewName={(next) => onChange({ ...value, workspace: { kind: 'new', name: next } })}
        />

        <RunsInRow
          label={t('office.runsIn.taskGroup', 'Task group')}
          value={
            value.taskGroup.kind === 'existing'
              ? value.taskGroup.id
              : value.taskGroup.kind === 'new'
                ? NEW
                : NONE
          }
          options={[
            { value: NONE, label: t('office.runsIn.noTaskGroup', 'No task group') },
            ...groups.map((group) => ({ value: group.id, label: group.name }))
          ]}
          disabled={!value.repoId}
          newLabel={t('office.runsIn.newTaskGroup', 'New task group…')}
          newName={name(value.taskGroup)}
          newPlaceholder={t('office.runsIn.taskGroupName', 'Task group name')}
          onSelect={(next) =>
            onChange({
              ...value,
              taskGroup:
                next === NEW
                  ? { kind: 'new', name: '' }
                  : next === NONE
                    ? { kind: 'none' }
                    : { kind: 'existing', id: next }
            })
          }
          onNewName={(next) => onChange({ ...value, taskGroup: { kind: 'new', name: next } })}
        />
      </div>
      {/* Why: task groups are kept with a git workspace on its host; a folder's stay on one device. */}
      <p className="text-xs text-muted-foreground">
        {t(
          'office.runsIn.gitOnly',
          'Offices run in a project’s git workspaces. Folder workspaces are not listed.'
        )}
      </p>
    </div>
  )
}
