import type { ReactNode } from 'react'
import type { TaskPageGroups } from '../../task-page-groups'
import { Popover, PopoverClose, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { linearLabelCountLabel } from './linear-attribute-count-labels'
import { LinearAttributeLoadFailure } from './LinearAttributeLoadFailure'
import { ChevronDown, LoaderCircle, Check, UserRound, FolderKanban, Tag } from 'lucide-react'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'

type NewLinearIssue = TaskPageGroups['newLinearIssue']

type SinglePickerProps = {
  disabled: boolean
  selectedId: string | null
  onPick: (id: string | null) => void
}

function AttributeTrigger({
  disabled,
  children
}: {
  disabled: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        disabled={disabled}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs border border-border/80 bg-muted/15 hover:bg-muted/50 active:bg-muted transition-colors text-foreground/80 cursor-pointer disabled:opacity-50"
      >
        {children}
        <ChevronDown className="size-3 text-muted-foreground/70" />
      </button>
    </PopoverTrigger>
  )
}

function AttributeHeading({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="text-[10px] font-semibold text-muted-foreground px-2 py-1 uppercase tracking-wider">
      {children}
    </div>
  )
}

function AttributeLoading(): React.JSX.Element {
  return (
    <div className="flex items-center justify-center p-4">
      <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
    </div>
  )
}

function AttributeOption({
  selected,
  staysOpen = false,
  onPick,
  children
}: {
  selected: boolean
  staysOpen?: boolean
  onPick: () => void
  children: ReactNode
}): React.JSX.Element {
  const Row = staysOpen ? 'button' : PopoverClose
  return (
    <Row
      type="button"
      onClick={onPick}
      className={`w-full flex items-center justify-between text-left px-2 py-1.5 text-xs rounded-sm hover:bg-muted transition-colors ${selected ? 'bg-muted font-medium text-foreground' : 'text-foreground/80'}`}
    >
      {children}
      {selected && <Check className="size-3 text-foreground" />}
    </Row>
  )
}

function ColorDot({ color }: { color: string | undefined }): React.JSX.Element {
  return (
    <span
      className="size-2 rounded-full flex-shrink-0"
      style={{ backgroundColor: color || '#a3a3a3' }}
    />
  )
}

function StatusPicker({
  disabled,
  states,
  selectedId,
  onPick
}: SinglePickerProps & { states: NewLinearIssue['newLinearStates'] }): React.JSX.Element {
  const t = useTranslate()
  const selectedState = states.data.find((s) => s.id === selectedId)
  return (
    <Popover>
      <AttributeTrigger disabled={disabled}>
        <ColorDot color={selectedState?.color} />
        <span>{selectedState?.name || t('auto.components.TaskPage.154b0fa623', 'Status')}</span>
      </AttributeTrigger>
      <PopoverContent align="start" className="w-56 p-1 popover-scroll-content scrollbar-sleek">
        <AttributeHeading>{t('auto.components.TaskPage.154b0fa623', 'Status')}</AttributeHeading>
        {states.loading ? (
          <AttributeLoading />
        ) : (
          <div>
            {states.error && states.data.length === 0 && <LinearAttributeLoadFailure />}
            {states.data.map((s) => (
              <AttributeOption
                key={s.id}
                selected={selectedId === s.id}
                onPick={() => onPick(s.id)}
              >
                <div className="flex items-center gap-2">
                  <ColorDot color={s.color} />
                  <span>{s.name}</span>
                </div>
              </AttributeOption>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function MemberAvatar({
  member
}: {
  member: NewLinearIssue['newLinearMembers']['data'][number] | undefined
}): React.JSX.Element {
  return member?.avatarUrl ? (
    <img
      src={member.avatarUrl}
      alt={member.displayName}
      className="size-3.5 rounded-full flex-shrink-0"
    />
  ) : (
    <UserRound className="size-3.5 text-muted-foreground opacity-70 forced-colors:opacity-100" />
  )
}

function AssigneePicker({
  disabled,
  members,
  selectedId,
  onPick
}: SinglePickerProps & { members: NewLinearIssue['newLinearMembers'] }): React.JSX.Element {
  const t = useTranslate()
  const assignee = members.data.find((m) => m.id === selectedId)
  return (
    <Popover>
      <AttributeTrigger disabled={disabled}>
        <MemberAvatar member={assignee} />
        {assignee ? (
          <span className="truncate max-w-[100px]">{assignee.displayName}</span>
        ) : (
          <span>{t('auto.components.TaskPage.d2a876ca53', 'Assignee')}</span>
        )}
      </AttributeTrigger>
      <PopoverContent align="start" className="w-64 p-1 popover-scroll-content scrollbar-sleek">
        <AttributeHeading>{t('auto.components.TaskPage.d2a876ca53', 'Assignee')}</AttributeHeading>
        {members.loading ? (
          <AttributeLoading />
        ) : (
          <div>
            <AttributeOption selected={selectedId === null} onPick={() => onPick(null)}>
              <div className="flex items-center gap-2">
                <UserRound className="size-3.5 text-muted-foreground opacity-50 forced-colors:opacity-100" />
                <span>{t('auto.components.TaskPage.42a9160321', 'Unassigned')}</span>
              </div>
            </AttributeOption>
            {members.error && members.data.length === 0 && <LinearAttributeLoadFailure />}
            {members.data.map((m) => (
              <AttributeOption
                key={m.id}
                selected={selectedId === m.id}
                onPick={() => onPick(m.id)}
              >
                <div className="flex items-center gap-2 truncate">
                  <MemberAvatar member={m} />
                  <span className="truncate">{m.displayName}</span>
                </div>
              </AttributeOption>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function PriorityPicker({
  disabled,
  priority,
  onPick
}: {
  disabled: boolean
  priority: number
  onPick: NewLinearIssue['setNewLinearIssuePriority']
}): React.JSX.Element {
  const t = useTranslate()
  const placeholder = t('auto.components.TaskPage.c8d5bec5f7', 'Priority')
  const options = [
    { val: 0, label: t('auto.components.TaskPage.713179dfdc', 'No priority') },
    { val: 1, label: t('auto.components.TaskPage.f373ab1a4f', 'Urgent') },
    { val: 2, label: t('auto.components.TaskPage.345b169f1f', 'High') },
    { val: 3, label: t('auto.components.TaskPage.7fd59c18d8', 'Medium') },
    { val: 4, label: t('auto.components.TaskPage.69591944e7', 'Low') }
  ]
  const chosen = options.find((p) => p.val !== 0 && p.val === priority)
  return (
    <Popover>
      <AttributeTrigger disabled={disabled}>
        <LinearPriorityIcon priority={priority} className="size-3.5" />
        <span>{chosen?.label ?? placeholder}</span>
      </AttributeTrigger>
      <PopoverContent align="start" className="w-48 p-1 popover-scroll-content scrollbar-sleek">
        <AttributeHeading>{placeholder}</AttributeHeading>
        {options.map((p) => (
          <AttributeOption key={p.val} selected={priority === p.val} onPick={() => onPick(p.val)}>
            <div className="flex items-center gap-2">
              <LinearPriorityIcon priority={p.val} className="size-3.5" />
              <span>{p.label}</span>
            </div>
          </AttributeOption>
        ))}
      </PopoverContent>
    </Popover>
  )
}

function ProjectPicker({
  disabled,
  projects,
  loading,
  failed,
  selectedId,
  onPick
}: SinglePickerProps & {
  projects: NewLinearIssue['newLinearIssueProjects']
  loading: boolean
  failed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const selectedProject = projects.find((p) => p.id === selectedId)
  return (
    <Popover>
      <AttributeTrigger disabled={disabled}>
        <FolderKanban className="size-3.5 text-muted-foreground/70" />
        <span className="truncate max-w-[120px]">
          {selectedProject?.name ||
            t('auto.components.TaskPage.linearProjectPlaceholder', 'Project')}
        </span>
      </AttributeTrigger>
      <PopoverContent align="start" className="w-64 p-1 popover-scroll-content scrollbar-sleek">
        <AttributeHeading>{t('auto.components.TaskPage.00022ec0ba', 'Project')}</AttributeHeading>
        {loading ? (
          <AttributeLoading />
        ) : (
          <div>
            <AttributeOption selected={selectedId === null} onPick={() => onPick(null)}>
              <div className="flex items-center gap-2">
                <FolderKanban className="size-3.5 text-muted-foreground/50" />
                <span>{t('auto.components.TaskPage.1742eafc14', 'No Project')}</span>
              </div>
            </AttributeOption>
            {failed && projects.length === 0 && <LinearAttributeLoadFailure />}
            {projects.map((p) => (
              <AttributeOption
                key={p.id}
                selected={selectedId === p.id}
                onPick={() => onPick(p.id)}
              >
                <div className="flex items-center gap-2 truncate">
                  <FolderKanban className="size-3.5 text-muted-foreground/70 flex-shrink-0" />
                  <span className="truncate">{p.name}</span>
                </div>
              </AttributeOption>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function LabelsPicker({
  disabled,
  labels,
  selectedIds,
  onChange
}: {
  disabled: boolean
  labels: NewLinearIssue['newLinearLabels']
  selectedIds: NewLinearIssue['newLinearIssueLabelIds']
  onChange: NewLinearIssue['setNewLinearIssueLabelIds']
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Popover>
      <AttributeTrigger disabled={disabled}>
        <Tag className="size-3.5 text-muted-foreground opacity-70 forced-colors:opacity-100" />
        <span>
          {selectedIds.length === 0
            ? t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')
            : linearLabelCountLabel(selectedIds.length, t)}
        </span>
      </AttributeTrigger>
      <PopoverContent align="start" className="w-64 p-1 popover-scroll-content scrollbar-sleek">
        <AttributeHeading>{t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')}</AttributeHeading>
        {labels.loading ? (
          <AttributeLoading />
        ) : (
          <div>
            {labels.error && labels.data.length === 0 && <LinearAttributeLoadFailure />}
            {labels.data.map((l) => {
              const selected = selectedIds.includes(l.id)
              return (
                <AttributeOption
                  key={l.id}
                  selected={selected}
                  staysOpen
                  onPick={() =>
                    onChange(
                      selected ? selectedIds.filter((id) => id !== l.id) : [...selectedIds, l.id]
                    )
                  }
                >
                  <div className="flex items-center gap-2">
                    <ColorDot color={l.color} />
                    <span>{l.name}</span>
                  </div>
                </AttributeOption>
              )
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function TaskPageLinearIssueAttributes({
  groups
}: {
  groups: Pick<TaskPageGroups, 'newLinearIssue'>
}): React.JSX.Element | null {
  const issue = groups.newLinearIssue
  const disabled = issue.newLinearIssueSubmitting
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/40 pt-4 mt-2">
      <StatusPicker
        disabled={disabled}
        states={issue.newLinearStates}
        selectedId={issue.newLinearIssueStateId}
        onPick={issue.setNewLinearIssueStateId}
      />
      <AssigneePicker
        disabled={disabled}
        members={issue.newLinearMembers}
        selectedId={issue.newLinearIssueAssigneeId}
        onPick={issue.setNewLinearIssueAssigneeId}
      />
      <PriorityPicker
        disabled={disabled}
        priority={issue.newLinearIssuePriority}
        onPick={issue.setNewLinearIssuePriority}
      />
      <ProjectPicker
        disabled={disabled}
        projects={issue.newLinearIssueProjects}
        loading={issue.newLinearIssueProjectsLoading}
        failed={issue.newLinearIssueProjectsFailed}
        selectedId={issue.newLinearIssueProjectId}
        onPick={issue.setNewLinearIssueProjectId}
      />
      <LabelsPicker
        disabled={disabled}
        labels={issue.newLinearLabels}
        selectedIds={issue.newLinearIssueLabelIds}
        onChange={issue.setNewLinearIssueLabelIds}
      />
    </div>
  )
}
