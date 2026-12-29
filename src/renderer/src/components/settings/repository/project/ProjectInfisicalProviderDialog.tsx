import { useState } from 'react'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import { InfisicalConnector } from '#shared/project/secrets/infisical-secret-schema'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogCancel, DialogError } from '../../../ui/dialog-parts'
import { useFieldError, useSubmitAttempt } from '../../../ui/field-error'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { InfisicalProviderIcon } from './SecretProviderIcons'

type Props = {
  initialConfig?: ProjectInfisicalConnector
  onOpenChange: (open: boolean) => void
  onSave: (config: ProjectInfisicalConnector) => Promise<void>
  onDisconnect: () => Promise<void>
}

export function ProjectInfisicalProviderDialog({
  initialConfig,
  onOpenChange,
  onSave,
  onDisconnect
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [projectId, setProjectId] = useState(initialConfig?.infisicalProjectId ?? '')
  const [environment, setEnvironment] = useState(initialConfig?.environment ?? '')
  const [path, setPath] = useState(initialConfig?.path ?? '/')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [attempted, setAttempted] = useSubmitAttempt()
  const draft = InfisicalConnector.safeParse({
    enabled: true,
    infisicalProjectId: projectId.trim(),
    environment: environment.trim(),
    path: path.trim()
  })
  const issues = draft.error?.issues ?? []
  const idError = useFieldError(
    attempted &&
      issues.some((issue) => issue.path[0] === 'infisicalProjectId') &&
      t('settings.project.infisical.invalidProjectId', 'Enter a valid Infisical project ID.')
  )
  const environmentError = useFieldError(
    attempted &&
      issues.some((issue) => issue.path[0] === 'environment') &&
      t('settings.project.infisical.invalidEnvironment', 'Enter a valid environment slug.')
  )
  const pathError = useFieldError(
    attempted &&
      issues.some((issue) => issue.path[0] === 'path') &&
      t(
        'settings.project.infisical.invalidPath',
        'Enter / or an absolute folder path such as /backend.'
      )
  )

  const persist = async (action: () => Promise<void>, failure: string): Promise<void> => {
    setSaving(true)
    setErrorText(null)
    try {
      await action()
    } catch {
      setErrorText(failure)
    }
    setSaving(false)
  }

  return (
    <Dialog open onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="form" busy={saving} scrollable>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <InfisicalProviderIcon />
              {initialConfig?.enabled
                ? t('settings.project.infisical.title', 'Infisical')
                : t('settings.project.infisical.connect', 'Connect Infisical')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.project.infisical.hostRequirements',
              'Install the Infisical CLI and configure a machine access token on each host that runs this project. After binding a key, use Check on that host to verify access.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            setAttempted(true)
            if (draft.success && !saving) {
              const { data } = draft
              void persist(
                () => onSave(data),
                t(
                  'settings.project.connectors.saveFailed',
                  'Could not save provider settings. Try again.'
                )
              )
            }
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="infisical-project-id" variant="dialog-field">
              {t('settings.project.infisical.projectId', 'Infisical project ID')}
            </Label>
            <Input
              id="infisical-project-id"
              variant="code"
              autoFocus
              disabled={saving}
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              {...idError.props}
            />
            {idError.hint}
          </div>
          <div className="space-y-1">
            <Label htmlFor="infisical-default-environment" variant="dialog-field">
              {t('settings.project.infisical.defaultEnvironment', 'Default environment')}
            </Label>
            <Input
              id="infisical-default-environment"
              variant="code"
              disabled={saving}
              value={environment}
              onChange={(event) => setEnvironment(event.target.value)}
              {...environmentError.props}
            />
            {environmentError.hint}
          </div>
          <div className="space-y-1">
            <Label htmlFor="infisical-default-path" variant="dialog-field">
              {t('settings.project.infisical.defaultPath', 'Default folder path')}
            </Label>
            <Input
              id="infisical-default-path"
              variant="code"
              disabled={saving}
              value={path}
              onChange={(event) => setPath(event.target.value)}
              {...pathError.props}
            />
            {pathError.hint}
          </div>
          {errorText ? <DialogError>{errorText}</DialogError> : null}
          <DialogFooter
            start={
              initialConfig?.enabled ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted-destructive"
                  disabled={saving}
                  onClick={() =>
                    void persist(
                      onDisconnect,
                      t(
                        'settings.project.connectors.disconnectFailed',
                        'Could not disconnect provider. Try again.'
                      )
                    )
                  }
                >
                  {t('settings.project.connectors.disconnect', 'Disconnect')}
                </Button>
              ) : undefined
            }
          >
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={saving}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
