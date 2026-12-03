import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type {
  PipelineProfile,
  PipelineSelection,
  PipelineStartSelection
} from '../../../../shared/pipelines/pipeline-contracts'
import type { WorkflowReleaseSummary } from '../../../../shared/pipelines/v3/workflow-release-summary'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'

export type PipelineChoice =
  | (PipelineSelection & { title: string; profile: PipelineProfile })
  | WorkflowReleaseSummary
export function pipelineChoiceKey(
  choice: PipelineChoice | PipelineStartSelection | WorkflowRunPin
) {
  if ('key' in choice) {
    return `v3:${choice.key.projectId}:${choice.key.id}:${choice.key.version}:${choice.digest}`
  }
  if ('engineVersion' in choice && choice.engineVersion) {
    return `v${choice.engineVersion}:${choice.digest}`
  }
  return `v1:${choice.id}`
}

export function PipelinePicker({
  profiles,
  selected,
  onSelect,
  disabled
}: {
  profiles: PipelineChoice[]
  selected: string
  onSelect: (id: string) => void
  disabled?: boolean
}) {
  const id = useId()
  const t = useTranslate()
  const chosen = profiles.find((profile) => pipelineChoiceKey(profile) === selected)
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('taskPipelines.label', 'Task pipeline')}</Label>
      <Select
        value={selected || 'none'}
        onValueChange={(value) => onSelect(value === 'none' ? '' : value)}
        disabled={disabled}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder={t('taskPipelines.none', 'None')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{t('taskPipelines.none', 'None')}</SelectItem>
          {profiles.map((profile) => (
            <SelectItem key={pipelineChoiceKey(profile)} value={pipelineChoiceKey(profile)}>
              {'key' in profile
                ? t(
                    'workspaceComposer.workflow.releaseOption',
                    '{{id}} · v{{version}} (published)',
                    {
                      id: profile.key.id,
                      version: profile.key.version
                    }
                  )
                : `${profile.title} · ${profile.version}`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {chosen && 'profile' in chosen && (
        <p className="text-xs text-muted-foreground">
          {t(
            'taskPipelines.description',
            'Plan → implement → checks → docs → independent review. Up to {{cycles}} fix cycles. Primary: {{primary}}; reviewer: {{reviewer}}.',
            {
              cycles: chosen.profile.maxFixCycles,
              primary: chosen.profile.roles.primary.agent,
              reviewer: chosen.profile.roles.reviewer.agent
            }
          )}
        </p>
      )}
    </div>
  )
}
