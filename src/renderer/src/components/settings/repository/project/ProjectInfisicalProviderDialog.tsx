import { useState } from 'react'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import {
  InfisicalConnector,
  InfisicalHostAuthSelectionSchema
} from '#shared/project/secrets/infisical-secret-schema'
import type {
  InfisicalHostAuthSelection,
  InfisicalHostAuthState
} from '#shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { InfisicalProviderIcon } from './SecretProviderIcons'

type Props = {
  initialConfig?: ProjectInfisicalConnector
  initialAuth?: InfisicalHostAuthState
  hostError?: string
  saveError?: string
  hosts: readonly HostComboboxOption[]
  hostId?: string
  onHostChange: (id: string) => void
  onOpenChange: (open: boolean) => void
  onSave: (config: ProjectInfisicalConnector, auth: InfisicalHostAuthSelection) => Promise<void>
  onDisconnect: () => Promise<void>
}

function initialFields(config: Props['initialConfig'], auth: Props['initialAuth']) {
  const saved =
    auth?.status === 'configured' || auth?.status === 'legacy' ? auth.selection : undefined
  return {
    mode: saved?.mode ?? ('cli-session' as const),
    profile: saved?.mode === 'cli-session' ? saved.profile : '',
    projectId: config?.infisicalProjectId ?? '',
    environment: config?.environment ?? '',
    path: config?.path ?? '/'
  }
}

export function ProjectInfisicalProviderDialog({
  initialConfig,
  initialAuth,
  hostError,
  saveError,
  hosts,
  hostId,
  onHostChange,
  onOpenChange,
  onSave,
  onDisconnect
}: Props): React.JSX.Element {
  const t = useTranslate()
  const initial = initialFields(initialConfig, initialAuth)
  const [mode, setMode] = useState(initial.mode)
  const [profile, setProfile] = useState(initial.profile)
  const [projectId, setProjectId] = useState(initial.projectId)
  const [environment, setEnvironment] = useState(initial.environment)
  const [path, setPath] = useState(initial.path)
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [attempted, setAttempted] = useSubmitAttempt()
  const auth = InfisicalHostAuthSelectionSchema.safeParse(
    mode === 'cli-session' ? { mode, profile } : { mode }
  )
  const dirty =
    mode !== initial.mode ||
    profile !== initial.profile ||
    projectId !== initial.projectId ||
    environment !== initial.environment ||
    path !== initial.path
  const canEdit = Boolean(initialAuth) && !saving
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
  const profileError = useFieldError(
    attempted &&
      !auth.success &&
      t('settings.project.infisical.invalidProfile', 'Enter a valid Infisical CLI profile name.')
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
      <DialogContent
        size="form"
        busy={saving}
        scrollable
        showCloseButton={!dirty}
        onPointerDownOutside={(event) => {
          if (dirty || saving) {
            event.preventDefault()
          }
        }}
        onEscapeKeyDown={(event) => {
          if (dirty || saving) {
            event.preventDefault()
          }
        }}
      >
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
              'The project, environment, and folder are shared. Your authentication choice applies to the selected host.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            setAttempted(true)
            if (draft.success && auth.success && canEdit) {
              const { data } = draft
              void persist(
                () => onSave(data, auth.data),
                t(
                  'settings.project.connectors.saveFailed',
                  'Could not save provider settings. Try again.'
                )
              )
            }
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="infisical-auth-host" variant="dialog-field">
              {t('settings.project.infisical.authHost', 'Execution host')}
            </Label>
            <HostCombobox
              id="infisical-auth-host"
              options={hosts}
              value={hostId ?? ''}
              onChange={onHostChange}
              disabled={dirty || saving || hosts.length < 2}
            />
          </div>
          <InfisicalAuthFields
            hostError={hostError}
            initialAuth={initialAuth}
            mode={mode}
            setMode={setMode}
            profile={profile}
            setProfile={setProfile}
            canEdit={canEdit}
            profileError={profileError}
          />
          <InfisicalScopeFields
            projectId={projectId}
            setProjectId={setProjectId}
            environment={environment}
            setEnvironment={setEnvironment}
            path={path}
            setPath={setPath}
            canEdit={canEdit}
            idError={idError}
            environmentError={environmentError}
            pathError={pathError}
          />
          {errorText || saveError ? <DialogError>{errorText ?? saveError}</DialogError> : null}
          <DialogFooter
            start={
              initialConfig?.enabled ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted-destructive"
                  disabled={!canEdit}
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
            <DialogCancel variant="ghost" disabled={saving} />
            <Button type="submit" size="sm" disabled={!canEdit}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function InfisicalAuthFields({
  hostError,
  initialAuth,
  mode,
  setMode,
  profile,
  setProfile,
  canEdit,
  profileError
}: {
  hostError?: string
  initialAuth?: InfisicalHostAuthState
  mode: InfisicalHostAuthSelection['mode']
  setMode: (mode: InfisicalHostAuthSelection['mode']) => void
  profile: string
  setProfile: (value: string) => void
  canEdit: boolean
  profileError: ReturnType<typeof useFieldError>
}) {
  const t = useTranslate()
  return hostError ? (
    <DialogError>{hostError}</DialogError>
  ) : !initialAuth ? (
    <p role="status" className="text-xs text-muted-foreground">
      {t('settings.project.infisical.authLoading', 'Loading host authentication…')}
    </p>
  ) : (
    <div className="space-y-2">
      <Label htmlFor="infisical-auth-mode" variant="dialog-field">
        {t('settings.project.infisical.authMethod', 'Authentication')}
      </Label>
      <Select
        value={mode}
        onValueChange={(value) => setMode(value === 'machine' ? 'machine' : 'cli-session')}
        disabled={!canEdit}
      >
        <SelectTrigger id="infisical-auth-mode" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="cli-session">
            {t('settings.project.infisical.cliSession', 'CLI Session')}
          </SelectItem>
          <SelectItem value="machine">
            {t('settings.project.infisical.machineIdentity', 'Machine Identity')}
          </SelectItem>
        </SelectContent>
      </Select>
      {initialAuth.status === 'stale' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.authChanged',
            'The connector changed. Confirm authentication again for this host.'
          )}
        </p>
      ) : null}
      {mode === 'cli-session' ? (
        <>
          <Label htmlFor="infisical-auth-profile" variant="dialog-field">
            {t('settings.project.infisical.cliProfile', 'CLI profile')}
          </Label>
          <Input
            id="infisical-auth-profile"
            variant="code"
            value={profile}
            disabled={!canEdit}
            onChange={(event) => setProfile(event.target.value)}
            {...profileError.props}
          />
          {profileError.hint}
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.infisical.cliProfileHelp',
              'Run infisical profile current --plain on this host to find the profile name. Use infisical login outside Orca to start or renew the session.'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.infisical.cliPermissions',
              'Uses the profile’s permissions to read shared keys, follow imports, and expand secret references. Programs running as the same system user may also access the CLI session.'
            )}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.machineHelp',
            'Configure a machine access token on this host.'
          )}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          'settings.project.infisical.authCheckHelp',
          'After binding a key, select this host and use Check to verify access.'
        )}
      </p>
    </div>
  )
}

function InfisicalScopeFields({
  projectId,
  setProjectId,
  environment,
  setEnvironment,
  path,
  setPath,
  canEdit,
  idError,
  environmentError,
  pathError
}: {
  projectId: string
  setProjectId: (value: string) => void
  environment: string
  setEnvironment: (value: string) => void
  path: string
  setPath: (value: string) => void
  canEdit: boolean
  idError: ReturnType<typeof useFieldError>
  environmentError: ReturnType<typeof useFieldError>
  pathError: ReturnType<typeof useFieldError>
}) {
  const t = useTranslate()
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor="infisical-project-id" variant="dialog-field">
          {t('settings.project.infisical.projectId', 'Infisical project ID')}
        </Label>
        <Input
          id="infisical-project-id"
          variant="code"
          autoFocus
          disabled={!canEdit}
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
          disabled={!canEdit}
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
          disabled={!canEdit}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          {...pathError.props}
        />
        {pathError.hint}
      </div>
    </>
  )
}
