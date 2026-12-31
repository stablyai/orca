import { InfisicalConnector } from '#shared/project/secrets/infisical-secret-schema'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import type { InfisicalHostAuthState } from '#shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { useFieldError } from '../../../ui/field-error'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { DialogError } from '../../../ui/dialog-parts'

export function InfisicalScopeWarning() {
  const t = useTranslate()
  return (
    <DialogError>
      {t(
        'settings.project.infisical.tokenScopeChanged',
        'Enter the access token again or choose another token source to save these changes.'
      )}
    </DialogError>
  )
}

export function initialInfisicalFields(
  config?: ProjectInfisicalConnector,
  auth?: InfisicalHostAuthState
) {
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

export function validInfisicalInstance(domain: string, trusted?: string): boolean {
  return (
    Boolean(domain) &&
    (domain === trusted ||
      [
        'https://app.infisical.com',
        'https://us.infisical.com',
        'https://eu.infisical.com'
      ].includes(domain))
  )
}

export function useInfisicalScopeValidation(
  { projectId, environment, path }: { projectId: string; environment: string; path: string },
  attempted: boolean
) {
  const t = useTranslate()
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
      t(
        'settings.project.infisical.invalidEnvironment',
        'Enter the Infisical environment slug, such as dev.'
      )
  )
  const pathError = useFieldError(
    attempted &&
      issues.some((issue) => issue.path[0] === 'path') &&
      t(
        'settings.project.infisical.invalidPath',
        'Start the folder path with /, for example /backend.'
      )
  )
  return { draft, idError, environmentError, pathError }
}

export function InfisicalScopeFields({
  projectId,
  setProjectId,
  environment,
  setEnvironment,
  path,
  setPath,
  onScopeEdit,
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
  onScopeEdit?: () => void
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
          onChange={(event) => {
            onScopeEdit?.()
            setProjectId(event.target.value)
          }}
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
          onChange={(event) => {
            onScopeEdit?.()
            setEnvironment(event.target.value)
          }}
          {...environmentError.props}
        />
        {environmentError.hint}
      </div>
      <div className="space-y-1">
        <Label htmlFor="infisical-default-path" variant="dialog-field">
          {t('settings.project.infisical.defaultPath', 'Default folder')}
        </Label>
        <Input
          id="infisical-default-path"
          variant="code"
          disabled={!canEdit}
          value={path}
          onChange={(event) => {
            onScopeEdit?.()
            setPath(event.target.value)
          }}
          {...pathError.props}
        />
        {pathError.hint}
      </div>
    </>
  )
}
