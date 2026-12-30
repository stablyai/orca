/** Local patch (item 188, S2): inline editor for a Matter issue's fields and Markdown body. */
import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  MATTER_ISSUE_PRIORITIES,
  MATTER_ISSUE_STATUSES,
  type MatterIssue,
  type MatterMember
} from '#shared/matter/matter-types'
import {
  useMatterIssueDraft,
  type MatterFieldPatch,
  type MatterIssueDraft
} from './use-matter-issue-draft'

export type { MatterFieldPatch } from './use-matter-issue-draft'

export function MatterIssueEditor({
  issue,
  members,
  saving,
  onSaveFields,
  onSaveContent,
  onSaveStatus,
  onSaveAssignees,
  onCancel
}: {
  issue: MatterIssue
  members: readonly MatterMember[]
  saving: boolean
  onSaveFields: (patch: MatterFieldPatch, baseRev: number) => Promise<MatterIssue | null>
  onSaveContent: (md: string, baseContentRev: number) => Promise<MatterIssue | null>
  onSaveStatus: (status: string, baseRev: number) => Promise<MatterIssue | null>
  onSaveAssignees: (memberIds: string[]) => Promise<MatterIssue | null>
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const draft = useMatterIssueDraft(issue)
  const {
    title,
    setTitle,
    md,
    setMd,
    selectedAssignees,
    fieldsDirty,
    contentDirty,
    assigneesDirty,
    toggleAssignee,
    fieldsBaseRev,
    statusBaseRev,
    contentBaseRev,
    buildFieldsPatch,
    reconcileFields,
    reconcileContent,
    reconcileStatus,
    reconcileAssignees
  } = draft
  const saveFields = async (): Promise<void> => {
    const patch = buildFieldsPatch()
    if (!patch) {
      return
    }
    const saved = await onSaveFields(patch, fieldsBaseRev)
    if (saved) {
      reconcileFields(saved)
    }
  }
  const saveStatus = async (): Promise<void> => {
    const saved = await onSaveStatus(draft.status, statusBaseRev)
    if (saved) {
      reconcileStatus(saved)
    }
  }
  const saveAssignees = async (): Promise<void> => {
    const saved = await onSaveAssignees(selectedAssignees)
    if (saved) {
      reconcileAssignees(saved)
    }
  }
  const saveContent = async (): Promise<void> => {
    const saved = await onSaveContent(md, contentBaseRev)
    if (saved) {
      reconcileContent(saved)
    }
  }

  return (
    <div className="mt-4 grid gap-4 text-sm">
      <div className="grid gap-1.5">
        <Label htmlFor={`matter-title-${issue.id}`}>
          {t('taskProviders.matter.titleLabel', 'Title')}
        </Label>
        <Input
          id={`matter-title-${issue.id}`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          disabled={saving}
        />
      </div>
      <MatterFieldsGrid
        issueId={issue.id}
        draft={draft}
        saving={saving}
        onSaveStatus={() => void saveStatus()}
      />
      <MatterAssigneesField
        issueId={issue.id}
        members={members}
        selected={selectedAssignees}
        saving={saving}
        onToggle={toggleAssignee}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void saveFields()}
          disabled={saving || !fieldsDirty || !title.trim()}
        >
          {t('taskProviders.matter.saveFields', 'Save fields')}
        </Button>
        {assigneesDirty ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void saveAssignees()}
            disabled={saving}
          >
            {t('taskProviders.matter.saveAssignees', 'Save assignees')}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={onCancel}
          disabled={saving}
        >
          <X className="size-3.5" />
          {t('taskProviders.matter.cancelEdit', 'Cancel')}
        </Button>
      </div>
      <MatterDescriptionField
        issueId={issue.id}
        md={md}
        saving={saving}
        dirty={contentDirty}
        onChange={setMd}
        onSave={() => void saveContent()}
      />
    </div>
  )
}

function MatterAssigneesField({
  issueId,
  members,
  selected,
  saving,
  onToggle
}: {
  issueId: string
  members: readonly MatterMember[]
  selected: readonly string[]
  saving: boolean
  onToggle: (memberId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {t('taskProviders.matter.assigneesLabel', 'Assignees')}
      </span>
      {members.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('taskProviders.matter.noMembers', 'No Matter members were returned.')}
        </p>
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {members.map((member) => {
            const id = `matter-assignee-${issueId}-${member.id}`
            return (
              <div key={member.id} className="flex items-center gap-1.5">
                <Checkbox
                  id={id}
                  size="sm"
                  checked={selected.includes(member.id)}
                  onCheckedChange={() => onToggle(member.id)}
                  disabled={saving}
                />
                <Label htmlFor={id} variant="control">
                  {member.name}
                </Label>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function MatterDescriptionField({
  issueId,
  md,
  saving,
  dirty,
  onChange,
  onSave
}: {
  issueId: string
  md: string
  saving: boolean
  dirty: boolean
  onChange: (value: string) => void
  onSave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={`matter-md-${issueId}`}>
        {t('taskProviders.matter.descriptionLabel', 'Description (Markdown)')}
      </Label>
      <Textarea
        id={`matter-md-${issueId}`}
        value={md}
        onChange={(event) => onChange(event.target.value)}
        rows={10}
        disabled={saving}
        variant="code"
        className="min-h-40"
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={onSave} disabled={saving || !dirty}>
          {t('taskProviders.matter.saveDescription', 'Save description')}
        </Button>
      </div>
    </div>
  )
}

function MatterFieldsGrid({
  issueId,
  draft,
  saving,
  onSaveStatus
}: {
  issueId: string
  draft: MatterIssueDraft
  saving: boolean
  onSaveStatus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    issueType,
    setIssueType,
    priority,
    setPriority,
    labels,
    setLabels,
    areas,
    setAreas,
    startDate,
    setStartDate,
    dueDate,
    setDueDate,
    status,
    setStatus,
    statusDirty
  } = draft
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`matter-status-${issueId}`}>
            {t('taskProviders.matter.statusLabel', 'Status')}
          </Label>
          <div className="flex gap-1.5">
            <Select value={status} onValueChange={setStatus} disabled={saving}>
              <SelectTrigger
                id={`matter-status-${issueId}`}
                size="sm"
                className="min-w-0 flex-1"
                aria-label={t('taskProviders.matter.statusLabel', 'Status')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MATTER_ISSUE_STATUSES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {statusDirty ? (
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={t('taskProviders.matter.applyStatus', 'Save status')}
                onClick={onSaveStatus}
                disabled={saving}
              >
                <Check className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`matter-type-${issueId}`}>
            {t('taskProviders.matter.typeLabel', 'Type')}
          </Label>
          <Input
            id={`matter-type-${issueId}`}
            value={issueType}
            onChange={(event) => setIssueType(event.target.value)}
            disabled={saving}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`matter-priority-${issueId}`}>
            {t('taskProviders.matter.priorityLabel', 'Priority')}
          </Label>
          <Select value={priority} onValueChange={setPriority} disabled={saving}>
            <SelectTrigger
              id={`matter-priority-${issueId}`}
              size="sm"
              aria-label={t('taskProviders.matter.priorityLabel', 'Priority')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MATTER_ISSUE_PRIORITIES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`matter-areas-${issueId}`}>
            {t('taskProviders.matter.areasLabel', 'Areas (comma separated)')}
          </Label>
          <Input
            id={`matter-areas-${issueId}`}
            value={areas}
            onChange={(event) => setAreas(event.target.value)}
            placeholder={t('taskProviders.matter.areasPlaceholder', 'area/backend')}
            disabled={saving}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`matter-labels-${issueId}`}>
            {t('taskProviders.matter.labelsLabel', 'Labels (comma separated)')}
          </Label>
          <Input
            id={`matter-labels-${issueId}`}
            value={labels}
            onChange={(event) => setLabels(event.target.value)}
            placeholder={t('taskProviders.matter.labelsPlaceholder', 'bug, backend')}
            disabled={saving}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`matter-start-${issueId}`}>
              {t('taskProviders.matter.startDateLabel', 'Start date')}
            </Label>
            <Input
              id={`matter-start-${issueId}`}
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              disabled={saving}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`matter-due-${issueId}`}>
              {t('taskProviders.matter.dueDateLabel', 'Due date')}
            </Label>
            <Input
              id={`matter-due-${issueId}`}
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              disabled={saving}
            />
          </div>
        </div>
      </div>
    </>
  )
}
