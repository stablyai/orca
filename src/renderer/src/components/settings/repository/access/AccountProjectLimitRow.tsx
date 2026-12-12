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
  account,
  projects,
  projectId,
  selected,
  disabled,
  onChange
}: {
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
        <div className="min-w-0">
          <Label htmlFor={id} className="break-all">
            {account.email}
          </Label>
          {account.organization ? (
            <p className="text-xs text-muted-foreground">{account.organization}</p>
          ) : null}
        </div>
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
        <fieldset className="space-y-2" disabled={disabled}>
          <legend className="mb-2 text-xs text-muted-foreground">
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
