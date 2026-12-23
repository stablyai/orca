import type React from 'react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useQuiboAutoStart } from './use-quibo-auto-start'
import { createQuiboTicketRpc } from './quibo-create-ticket-client'
import {
  internalTicketChoice,
  type QuiboStandingAgentsReading
} from './quibo-internal-ticket-choice'
import {
  QuiboAssignToField,
  QuiboTicketKindField,
  useQuiboInternalTicketFields
} from './QuiboInternalTicketFields'
import { QuiboWorkflowField, useQuiboWorkflowField } from './QuiboWorkflowField'

/** Why no ticket can be added right now; null when one can. */
export function newTicketBlocker(snapshot: QuiboOrgSnapshot | null, t: Translate): string | null {
  if (!snapshot) {
    return t('quibo.shell.tasks.newWaiting', 'Still reading this organisation.')
  }
  if (!snapshot.online) {
    return t('quibo.shell.tasks.newOffline', 'The engine of this organisation is not reachable.')
  }
  if (snapshot.actorRole === 'viewer') {
    return t('quibo.shell.tasks.newViewer', 'Viewers cannot add tickets in this organisation.')
  }
  if (snapshot.projects.length === 0) {
    return snapshot.unread?.includes('projects')
      ? t(
          'quibo.shell.tasks.newProjectsUnread',
          'Could not read the projects of this organisation.'
        )
      : t(
          'quibo.shell.tasks.newNoProjects',
          'This organisation has no project yet, and a ticket needs one.'
        )
  }
  return null
}

/** What happens to a new ticket here. An engine that does not say may start it, as older ones do. */
function whatHappens(saved: QuiboAutoStart | null, t: Translate): string {
  if (!saved) {
    return t('quibo.shell.tasks.newStartChecking', 'Checking whether it waits for Launch…')
  }
  if (saved.status !== 'ready') {
    return t(
      'quibo.shell.tasks.newStartsMaybe',
      'An agent may start on it right away if a computer there has Run agents on.'
    )
  }
  return saved.enabled
    ? t(
        'quibo.shell.tasks.newStarts',
        'Auto-start is on, so an agent may start on it right away if a computer there has Run agents on.'
      )
    : t('quibo.shell.tasks.newWaits', 'It waits until someone presses Launch.')
}

export function QuiboNewTicketDialog({
  target,
  computerName,
  snapshot,
  standingAgents,
  onRefresh,
  onCreated,
  onClose
}: {
  target: RuntimeClientTarget
  /** The computer it goes through, when more than one is on screen. */
  computerName?: string
  snapshot: QuiboOrgSnapshot
  standingAgents: QuiboStandingAgentsReading
  /** Reads the list again, so the new ticket is in it. */
  onRefresh: () => Promise<void>
  onCreated: (ticketId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { projects, org } = snapshot
  const { saved: autoStart } = useQuiboAutoStart(target, org.name)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [projectId, setProjectId] = useState(projects.length === 1 ? projects[0].id : '')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const titleField = useRequiredField(title)
  const projectField = useRequiredField(projectId)
  const kind = useQuiboInternalTicketFields(internalTicketChoice(snapshot, standingAgents, t))
  const workflow = useQuiboWorkflowField(target, org.name)

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const complete = [
      titleField.validate(),
      projectField.validate(),
      kind.validate(),
      kind.internal || workflow.validate()
    ].every(Boolean)
    if (!complete || saving) {
      return
    }
    setSaving(true)
    setProblem(null)
    const result = await createQuiboTicketRpc(target, {
      orgName: org.name,
      projectId,
      title: title.trim(),
      body: body.trim(),
      ...(kind.internal
        ? kind.role
          ? { internalFor: kind.role }
          : {}
        : { workflowName: workflow.workflowName })
    })
    if (result.ok) {
      await onRefresh()
      onCreated(result.ticketId)
      return
    }
    if ('needsUpdate' in result) {
      setProblem(
        t(
          'quibo.shell.tasks.newNeedsUpdate',
          'The computer that runs this organisation cannot add tickets yet. Update Quibo there.'
        )
      )
    } else if (result.unconfirmed) {
      setProblem(
        t(
          'quibo.shell.tasks.newUnconfirmed',
          'The engine did not confirm the ticket, but it may have added it. Look in the list before you try again.'
        )
      )
      void onRefresh()
    } else {
      setProblem(
        t('quibo.shell.tasks.newRefused', 'Not added: {{reason}}', { reason: result.error ?? '' })
      )
    }
    setSaving(false)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent scrollable data-testid="quibo-new-ticket">
        <DialogHeader>
          <DialogTitle>{t('quibo.shell.tasks.newTicket', 'New ticket')}</DialogTitle>
          <DialogDescription>
            {kind.internal
              ? t(
                  'quibo.shell.tasks.newInternalDescription',
                  'Adds an internal ticket to the Quibo Engine of {{organisation}}. It is never sent to Notion.',
                  { organisation: org.name }
                )
              : t(
                  'quibo.shell.tasks.newDescription',
                  'Adds a ticket to the Quibo Engine of {{organisation}}. It is not added to Notion.',
                  { organisation: org.name }
                )}{' '}
            {computerName
              ? `${t('quibo.shell.tasks.newThrough', 'It goes through {{computer}}.', { computer: computerName })} `
              : null}
            {whatHappens(autoStart, t)}
          </DialogDescription>
        </DialogHeader>
        <form id={id} className="space-y-4" onSubmit={(event) => void submit(event)} noValidate>
          <QuiboTicketKindField fields={kind} disabled={saving} />
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-title`}>{t('quibo.shell.tasks.newTitle', 'Title')}</Label>
            <Input
              id={`${id}-title`}
              autoFocus
              autoComplete="off"
              maxLength={300}
              value={title}
              disabled={saving}
              onChange={(event) => setTitle(event.target.value)}
              {...titleField.props}
            />
            {titleField.hint}
          </div>
          <QuiboAssignToField fields={kind} disabled={saving} />
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-project`}>{t('quibo.shell.tasks.newProject', 'Project')}</Label>
            <Select value={projectId} onValueChange={setProjectId} disabled={saving}>
              <SelectTrigger id={`${id}-project`} className="w-full" {...projectField.props}>
                <SelectValue
                  placeholder={t('quibo.shell.tasks.newProjectPlaceholder', 'Choose a project')}
                />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {projectField.hint}
          </div>
          {kind.internal ? null : <QuiboWorkflowField field={workflow} disabled={saving} />}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-body`}>
              {t('quibo.shell.tasks.newBody', 'Description (optional)')}
            </Label>
            <Textarea
              id={`${id}-body`}
              rows={5}
              maxLength={20_000}
              value={body}
              disabled={saving}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
          {problem ? (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            {t('quibo.shell.tasks.newCancel', 'Cancel')}
          </Button>
          <Button type="submit" form={id} disabled={saving || (!kind.internal && workflow.loading)}>
            {saving ? <LoadingSpinner className="size-3.5" /> : null}
            {t('quibo.shell.tasks.newSubmit', 'Add ticket')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
