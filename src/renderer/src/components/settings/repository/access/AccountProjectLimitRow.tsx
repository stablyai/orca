import { useId } from 'react'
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

export type AccessAccount = { id: string; email: string; organization?: string | null }
export type AccessProject = { id: string; label: string }

export function AccountProjectLimitRow({
  agentLabel,
  account,
  projects,
  projectId,
  selected,
  disabled,
  onChange
}: {
  agentLabel: string
  account: AccessAccount
  projects: readonly AccessProject[]
  projectId: string
  selected: readonly string[] | undefined
  disabled: boolean
  onChange: (ids: string[] | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div data-settings-row="" className="space-y-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Label id={`${id}-name`} htmlFor={id} className="min-w-0 flex-col items-start break-all">
          <span>{account.email}</span>{' '}
          <span className="text-xs font-normal text-muted-foreground">
            {agentLabel}
            {account.organization ? <> · {account.organization}</> : null}
          </span>
        </Label>
        <Select
          value={selected === undefined ? 'all' : 'selected'}
          disabled={disabled}
          onValueChange={(value) => onChange(value === 'all' ? undefined : [projectId])}
        >
          <SelectTrigger id={id} className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {t('settings.project.agentAccess.everyProject', 'Every project')}
            </SelectItem>
            <SelectItem value="selected">
              {t('settings.project.agentAccess.selectedProjects', 'Selected projects')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      {selected !== undefined ? (
        <fieldset
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-help`}
          className="space-y-2"
          disabled={disabled}
        >
          <legend id={`${id}-help`} className="mb-2 text-xs text-muted-foreground">
            {t(
              'settings.project.agentAccess.projectLimitHelp',
              'This account is blocked in projects that are not selected.'
            )}
          </legend>
          {projects.map((project) => (
            <Label key={project.id} variant="control">
              <Checkbox
                checked={selected.includes(project.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, project.id]
                      : selected.filter((value) => value !== project.id)
                  )
                }
              />
              {project.label}
            </Label>
          ))}
          {selected.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.agentAccess.noProjects',
                'This account cannot start in any project.'
              )}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  )
}
