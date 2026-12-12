import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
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

export function UnavailableAccountLimitRow({
  agentLabel,
  accountId,
  projects,
  selected,
  disabled,
  loading,
  onClear
}: {
  agentLabel: string
  accountId: string
  projects: readonly AccessProject[]
  selected: readonly string[]
  disabled: boolean
  loading: boolean
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  return (
    <div data-settings-row="" role="group" aria-labelledby={id} className="space-y-2 py-3">
      <div id={id} className="break-all text-sm font-medium">
        {agentLabel} ·{' '}
        {loading
          ? t('settings.project.agentAccess.loadingAccount', 'Loading account…')
          : t('settings.project.agentAccess.missingAccount', 'Unavailable account')}
        <div className="text-xs font-normal text-muted-foreground">{accountId}</div>
      </div>
      <p className="break-words text-xs text-muted-foreground">
        {selected.length === 0
          ? t(
              'settings.project.agentAccess.noProjects',
              'This account cannot start in any project.'
            )
          : t(
              'settings.project.agentAccess.retainedProjects',
              'This limit still allows only {{projects}}.',
              {
                projects: selected
                  .map((key) => projects.find((p) => p.id === key)?.label ?? key)
                  .join(', ')
              }
            )}
      </p>
      {loading ? null : confirming ? (
        <>
          <p role="alert" className="text-sm">
            {t(
              'settings.project.agentAccess.confirmClear',
              'Clear this account limit across this host? Project rules will stay in place.'
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                setConfirming(false)
                onClear()
              }}
            >
              {t('settings.project.agentAccess.clearLimit', 'Clear limit')}
            </Button>
          </div>
        </>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => setConfirming(true)}
        >
          {t('settings.project.agentAccess.reviewLimit', 'Clear limit…')}
        </Button>
      )}
    </div>
  )
}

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
