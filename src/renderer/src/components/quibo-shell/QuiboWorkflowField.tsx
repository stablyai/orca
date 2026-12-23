import type React from 'react'
import { useEffect, useId, useState } from 'react'
import { useRequiredField } from '@/components/ui/field-error'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgDirectory } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getQuiboOrgDirectoryRpc } from './quibo-runtime-client'

// The engine's workflow names have no spaces around them, so none can be this one.
const NO_WORKFLOW = ' none '

/** The workflow of a new ticket: the organisation's only one, or the one the person picks. */
export function useQuiboWorkflowField(target: RuntimeClientTarget, orgName: string) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [directory, setDirectory] = useState<QuiboOrgDirectory | null>(null)
  const [chosen, setChosen] = useState('')
  useEffect(() => {
    let current = true
    void getQuiboOrgDirectoryRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      orgName
    )
      .catch((): QuiboOrgDirectory => ({ status: 'unavailable', error: '' }))
      .then((answer) => current && setDirectory(answer))
    return () => {
      current = false
    }
  }, [environmentId, orgName])

  const listed = directory?.status === 'ready' ? directory.workflows : null
  const workflows = (listed ?? []).filter(({ disabled }) => !disabled)
  const value = chosen || (workflows.length === 1 ? workflows[0].name : '')
  const required = useRequiredField(value)
  return {
    loading: directory === null,
    unread: directory !== null && listed === null,
    workflows,
    value,
    setValue: setChosen,
    required,
    /** Undefined when the ticket gets none. */
    workflowName: workflows.find(({ name }) => name === value)?.name,
    validate: () => workflows.length === 0 || required.validate()
  }
}

export function QuiboWorkflowField({
  field: { loading, unread, workflows, value, setValue, required, workflowName },
  disabled
}: {
  field: ReturnType<typeof useQuiboWorkflowField>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const steps = workflows.find(({ name }) => name === workflowName)?.steps
  const oneRun = t(
    'quibo.shell.tasks.newNoWorkflowNote',
    'One agent does the whole ticket in a single run, with no test, review or approval step.'
  )
  const note = loading
    ? t('quibo.shell.tasks.newWorkflowsReading', 'Reading the workflows of this organisation…')
    : unread
      ? `${t('quibo.shell.tasks.newWorkflowsUnread', 'Could not read the workflows of this organisation, so the ticket gets none.')} ${oneRun}`
      : workflows.length === 0
        ? `${t('quibo.shell.tasks.newNoWorkflows', 'This organisation has no workflow.')} ${oneRun}`
        : steps
          ? steps.map(({ name }) => name).join(' › ')
          : value === NO_WORKFLOW
            ? oneRun
            : null
  return (
    <div className="space-y-1.5" data-testid="quibo-new-ticket-workflow">
      {workflows.length > 0 ? (
        <>
          <Label htmlFor={id}>{t('quibo.shell.tasks.newWorkflow', 'Workflow')}</Label>
          <Select value={value} onValueChange={setValue} disabled={disabled}>
            <SelectTrigger id={id} className="w-full" {...required.props}>
              <SelectValue
                placeholder={t('quibo.shell.tasks.newWorkflowPlaceholder', 'Choose a workflow')}
              />
            </SelectTrigger>
            <SelectContent>
              {workflows.map(({ name }) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
              <SelectItem value={NO_WORKFLOW}>
                {t('quibo.shell.tasks.newNoWorkflow', 'No workflow')}
              </SelectItem>
            </SelectContent>
          </Select>
          {required.hint}
        </>
      ) : null}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  )
}
