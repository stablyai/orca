/** Local patch (item 188, S2): create a Matter ISS (PRJ + title + description + type + priority/labels). */
import { useId, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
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
  MATTER_ISSUE_TYPES,
  type MatterIssue,
  type MatterProject
} from '#shared/matter/matter-types'

export function MatterCreateIssueDialog({
  open,
  onOpenChange,
  projects,
  defaultProjectId,
  saving,
  error,
  onCreate
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projects: readonly MatterProject[]
  defaultProjectId: string | null
  saving: boolean
  error: string | null
  onCreate: (input: {
    title: string
    issueType: string
    projectId: string | null
    md: string | null
    priority: string | null
    labels: string[]
  }) => Promise<MatterIssue | null>
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const projectSelectId = useId()
  const typeSelectId = useId()
  const prioritySelectId = useId()
  const labelsId = useId()
  const mdId = useId()
  const [title, setTitle] = useState('')
  const [projectId, setProjectId] = useState(defaultProjectId ?? 'none')
  const [issueType, setIssueType] = useState<string>('task')
  const [priority, setPriority] = useState('none')
  const [labels, setLabels] = useState('')
  const [md, setMd] = useState('')
  // Reset the draft each time the dialog opens; a failed create keeps the text so Retry works.
  const resetDraft = (): void => {
    setTitle('')
    setProjectId(defaultProjectId ?? 'none')
    setIssueType('task')
    setPriority('none')
    setLabels('')
    setMd('')
  }
  const handleOpenChange = (next: boolean): void => {
    if (!next) {
      resetDraft()
    }
    onOpenChange(next)
  }
  const submit = async (): Promise<void> => {
    const trimmedTitle = title.trim()
    if (!trimmedTitle || saving) {
      return
    }
    const created = await onCreate({
      title: trimmedTitle,
      issueType,
      projectId: projectId === 'none' ? null : projectId,
      md: md.trim() ? md : null,
      priority: priority === 'none' ? null : priority,
      labels: labels
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    })
    if (created) {
      resetDraft()
    }
  }
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('taskProviders.matter.createTitle', 'New Matter issue')}</DialogTitle>
          <DialogDescription>
            {t(
              'taskProviders.matter.createDescription',
              'Create an issue in Matter and open it here.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-sm">
          <div className="grid gap-1.5">
            <Label htmlFor={titleId}>{t('taskProviders.matter.titleLabel', 'Title')}</Label>
            <Input
              id={titleId}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('taskProviders.matter.createTitlePlaceholder', 'Fix the thing')}
              disabled={saving}
              autoFocus
            />
          </div>
          <MatterCreateSelects
            ids={{ projectSelectId, typeSelectId, prioritySelectId }}
            projects={projects}
            projectId={projectId}
            setProjectId={setProjectId}
            issueType={issueType}
            setIssueType={setIssueType}
            priority={priority}
            setPriority={setPriority}
            saving={saving}
          />
          <div className="grid gap-1.5">
            <Label htmlFor={labelsId}>
              {t('taskProviders.matter.labelsLabel', 'Labels (comma separated)')}
            </Label>
            <Input
              id={labelsId}
              value={labels}
              onChange={(event) => setLabels(event.target.value)}
              placeholder={t('taskProviders.matter.labelsPlaceholder', 'bug, backend')}
              disabled={saving}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={mdId}>
              {t('taskProviders.matter.descriptionLabel', 'Description (Markdown)')}
            </Label>
            <Textarea
              id={mdId}
              value={md}
              onChange={(event) => setMd(event.target.value)}
              rows={6}
              disabled={saving}
              variant="code"
            />
          </div>
          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={saving}
          >
            {t('taskProviders.matter.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={saving || !title.trim()}>
            {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('taskProviders.matter.createSubmit', 'Create issue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MatterCreateSelects({
  ids,
  projects,
  projectId,
  setProjectId,
  issueType,
  setIssueType,
  priority,
  setPriority,
  saving
}: {
  ids: { projectSelectId: string; typeSelectId: string; prioritySelectId: string }
  projects: readonly MatterProject[]
  projectId: string
  setProjectId: (value: string) => void
  issueType: string
  setIssueType: (value: string) => void
  priority: string
  setPriority: (value: string) => void
  saving: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { projectSelectId, typeSelectId, prioritySelectId } = ids
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="grid gap-1.5">
        <Label htmlFor={projectSelectId}>{t('taskProviders.matter.projectLabel', 'Project')}</Label>
        <Select value={projectId} onValueChange={setProjectId} disabled={saving}>
          <SelectTrigger
            id={projectSelectId}
            size="sm"
            aria-label={t('taskProviders.matter.projectLabel', 'Project')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">
              {t('taskProviders.matter.noProject', 'No project')}
            </SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.key ? `${project.key} ${project.title}` : project.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={typeSelectId}>{t('taskProviders.matter.typeLabel', 'Type')}</Label>
        <Select value={issueType} onValueChange={setIssueType} disabled={saving}>
          <SelectTrigger
            id={typeSelectId}
            size="sm"
            aria-label={t('taskProviders.matter.typeLabel', 'Type')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MATTER_ISSUE_TYPES.map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={prioritySelectId}>
          {t('taskProviders.matter.priorityLabel', 'Priority')}
        </Label>
        <Select value={priority} onValueChange={setPriority} disabled={saving}>
          <SelectTrigger
            id={prioritySelectId}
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
  )
}
