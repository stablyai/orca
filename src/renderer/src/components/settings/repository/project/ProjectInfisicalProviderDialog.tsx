import { useState } from 'react'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import { InfisicalHostAuthSelectionSchema } from '#shared/project/secrets/infisical-secret-schema'
import { sameInfisicalConnector } from '#shared/project/secrets/infisical-connector-config'
import type {
  InfisicalHostAuthSelection,
  InfisicalHostAuthState,
  InfisicalMachineAuthStatus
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
import { Label } from '../../../ui/label'
import { InfisicalConnectionFeedback } from './InfisicalConnectionFeedback'
import { InfisicalProviderIcon } from './SecretProviderIcons'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  InfisicalAuthFields,
  InfisicalMachineFields,
  infisicalVerificationFailures,
  machineTokenError
} from './ProjectInfisicalConnectionFields'
import {
  InfisicalScopeFields,
  InfisicalScopeWarning,
  initialInfisicalFields,
  useInfisicalScopeValidation,
  validInfisicalInstance
} from './ProjectInfisicalScopeFields'

import {
  useInfisicalConnection,
  type MachineChange,
  type VerifyInfisicalConnection
} from './use-infisical-connection'

type Props = {
  initialConfig?: ProjectInfisicalConnector
  initialAuth?: InfisicalHostAuthState
  machineStatus?: InfisicalMachineAuthStatus
  onVerify?: VerifyInfisicalConnection
  hostError?: string
  onReloadHost?: () => void
  saveError?: string
  hosts: readonly HostComboboxOption[]
  hostId?: string
  onHostChange: (id: string) => void
  onOpenChange: (open: boolean) => void
  onSave: (
    config: ProjectInfisicalConnector,
    auth: InfisicalHostAuthSelection,
    machine?: MachineChange
  ) => Promise<void>
  onDisconnect: () => Promise<void>
}

export function ProjectInfisicalProviderDialog({
  initialConfig,
  initialAuth,
  machineStatus,
  onVerify,
  hostError,
  onReloadHost,
  saveError,
  hosts,
  hostId,
  onHostChange,
  onOpenChange,
  onSave,
  onDisconnect
}: Props): React.JSX.Element {
  const t = useTranslate()
  const initial = initialInfisicalFields(initialConfig, initialAuth)
  const [mode, setMode] = useState(initial.mode)
  const [profile, setProfile] = useState(initial.profile)
  const connection = useInfisicalConnection(initial, machineStatus, onVerify)
  const {
    discovered,
    result,
    setResult,
    tokenEdited,
    initialAction,
    initialDomain,
    machineAction,
    domain,
    clearVerification,
    machineChange
  } = connection
  const [projectId, setProjectId] = useState(initial.projectId)
  const [environment, setEnvironment] = useState(initial.environment)
  const [path, setPath] = useState(initial.path)
  const { saving, errorText, persist } = useInfisicalPersistence(clearVerification, setResult)
  const [attempted, setAttempted] = useSubmitAttempt()
  const auth = InfisicalHostAuthSelectionSchema.safeParse(
    mode === 'cli-session' ? { mode, profile: profile || discovered } : { mode }
  )
  const dirty =
    mode !== initial.mode ||
    profile !== initial.profile ||
    machineAction !== initialAction ||
    domain !== initialDomain ||
    tokenEdited ||
    projectId !== initial.projectId ||
    environment !== initial.environment ||
    path !== initial.path
  const canEdit = Boolean(initialAuth) && !saving
  const { draft, idError, environmentError, pathError } = useInfisicalScopeValidation(
    { projectId, environment, path },
    attempted
  )
  const keepingMachineToken = mode === 'machine' && machineAction === 'keep'
  const requiresNewToken =
    keepingMachineToken && draft.success && !sameInfisicalConnector(initialConfig, draft.data)
  const requiresVerifiedSession =
    Boolean(onVerify) && mode === 'cli-session' && result?.status !== 'verified'
  const profileError = useFieldError(
    attempted &&
      !auth.success &&
      t(
        'settings.project.infisical.invalidProfile',
        'Enter the profile name shown by infisical profile current --plain.'
      )
  )

  const canSave =
    canEdit &&
    !requiresNewToken &&
    !(machineStatus && mode === 'machine' && machineAction === 'replace' && !domain) &&
    !requiresVerifiedSession
  const disconnect = () =>
    void persist(
      onDisconnect,
      t('settings.project.connectors.disconnectFailed', 'Could not disconnect provider. Try again.')
    )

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
        <InfisicalDialogHeader connected={Boolean(initialConfig?.enabled)} />

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            setAttempted(true)
            if (
              draft.success &&
              auth.success &&
              canEdit &&
              !requiresNewToken &&
              !requiresVerifiedSession
            ) {
              const { data } = draft
              const nextMachine =
                auth.data.mode === 'machine' && machineStatus ? machineChange() : undefined
              const status = machineTokenError(nextMachine)
              if (status) {
                setResult({ status })
                return
              }
              if (
                nextMachine?.action === 'replace' &&
                !validInfisicalInstance(nextMachine.domain, machineStatus?.trustedDomain)
              ) {
                setResult({ status: 'domain-untrusted' })
                return
              }
              void persist(
                () => onSave(data, auth.data, nextMachine),
                t(
                  'settings.project.connectors.saveFailed',
                  'Could not save provider settings. Try again.'
                )
              )
            }
          }}
        >
          <InfisicalHostField
            hosts={hosts}
            hostId={hostId}
            onHostChange={onHostChange}
            disabled={dirty || saving}
          />
          <InfisicalAuthentication
            connection={connection}
            initialAuth={initialAuth}
            machineStatus={machineStatus}
            hostError={hostError}
            onReloadHost={onReloadHost}
            mode={mode}
            setMode={setMode}
            profile={profile}
            setProfile={setProfile}
            managed={Boolean(onVerify)}
            requiresNewToken={requiresNewToken}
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
            onScopeEdit={keepingMachineToken ? clearVerification : undefined}
            canEdit={canEdit}
            idError={idError}
            environmentError={environmentError}
            pathError={pathError}
          />
          {requiresNewToken ? <InfisicalScopeWarning /> : null}
          {errorText || saveError ? <DialogError>{errorText ?? saveError}</DialogError> : null}
          <InfisicalDialogFooter
            saving={saving}
            canEdit={canEdit}
            canSave={canSave}
            onDisconnect={initialConfig?.enabled ? disconnect : undefined}
          />
        </form>
      </DialogContent>
    </Dialog>
  )
}

function useInfisicalPersistence(
  clearVerification: ReturnType<typeof useInfisicalConnection>['clearVerification'],
  setResult: ReturnType<typeof useInfisicalConnection>['setResult']
) {
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  async function persist(action: () => Promise<void>, failure: string): Promise<void> {
    clearVerification(true)
    setSaving(true)
    setErrorText(null)
    try {
      await action()
    } catch (error) {
      const status = infisicalVerificationFailures.find((code) =>
        hasRuntimeRpcErrorCode(error, `infisical_verify_${code}`)
      )
      if (status) {
        setResult({ status })
      } else {
        setErrorText(failure)
      }
    }
    setSaving(false)
  }

  return { saving, errorText, persist }
}

function InfisicalDialogHeader({ connected }: { connected: boolean }) {
  const t = useTranslate()
  return (
    <DialogHeader>
      <DialogTitle>
        <span className="inline-flex items-center gap-2">
          <InfisicalProviderIcon />
          {connected
            ? t('settings.project.infisical.title', 'Infisical')
            : t('settings.project.infisical.connect', 'Connect Infisical')}
        </span>
      </DialogTitle>
      <DialogDescription>
        {t(
          'settings.project.infisical.hostRequirements',
          'All hosts share the project, environment, and folder. Each host signs in separately.'
        )}
      </DialogDescription>
    </DialogHeader>
  )
}

function InfisicalHostField({
  hosts,
  hostId,
  onHostChange,
  disabled
}: Pick<Props, 'hosts' | 'hostId' | 'onHostChange'> & { disabled: boolean }) {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label htmlFor="infisical-auth-host" variant="dialog-field">
        {t('settings.project.infisical.authHost', 'Host')}
      </Label>
      <HostCombobox
        id="infisical-auth-host"
        options={hosts}
        value={hostId ?? ''}
        onChange={onHostChange}
        disabled={disabled || hosts.length < 2}
      />
    </div>
  )
}

function InfisicalAuthentication({
  connection,
  initialAuth,
  machineStatus,
  hostError,
  onReloadHost,
  mode,
  setMode,
  profile,
  setProfile,
  managed,
  requiresNewToken,
  canEdit,
  profileError
}: Pick<Props, 'initialAuth' | 'machineStatus' | 'hostError' | 'onReloadHost'> & {
  connection: ReturnType<typeof useInfisicalConnection>
  mode: InfisicalHostAuthSelection['mode']
  setMode: (mode: InfisicalHostAuthSelection['mode']) => void
  profile: string
  setProfile: (profile: string) => void
  managed: boolean
  requiresNewToken: boolean
  canEdit: boolean
  profileError: ReturnType<typeof useFieldError>
}) {
  const {
    discovered,
    choices,
    result,
    verifying,
    setTokenEdited,
    machineAction,
    setMachineAction,
    domain,
    changeMachineDomain,
    tokenInput,
    clearVerification,
    machineChange,
    verify
  } = connection
  return (
    <InfisicalAuthFields
      hostError={hostError}
      onReloadHost={onReloadHost}
      initialAuth={initialAuth}
      mode={mode}
      setMode={(next) => {
        clearVerification()
        setMode(next)
        if (next === 'cli-session') {
          verify({ mode: next, profile: profile || undefined })
        }
      }}
      profile={profile || discovered}
      setProfile={(next) => {
        clearVerification()
        setProfile(next)
        verify({ mode: 'cli-session', profile: next })
      }}
      choices={choices}
      listingDisabled={verifying}
      onListProfiles={() =>
        verify(
          { mode: 'cli-session', profile: profile || undefined, listProfiles: true },
          { manual: true }
        )
      }
      managed={managed}
      savedMachineToken={Boolean(machineStatus?.storedDomain)}
      machineFields={
        machineStatus ? (
          <InfisicalMachineFields
            status={machineStatus}
            action={machineAction}
            domain={domain}
            token={tokenInput}
            disabled={!canEdit}
            onAction={(next) => {
              clearVerification()
              setTokenEdited(false)
              setMachineAction(next)
            }}
            onDomain={changeMachineDomain}
            onTokenEdit={() => {
              clearVerification()
              setTokenEdited(true)
            }}
          />
        ) : undefined
      }
      feedback={
        managed ? (
          <InfisicalConnectionFeedback
            result={requiresNewToken ? undefined : result}
            busy={verifying}
            disabled={
              !canEdit ||
              requiresNewToken ||
              (mode === 'machine' &&
                (machineAction === 'remove' || (machineAction === 'replace' && !domain)))
            }
            onVerify={() =>
              verify(
                mode === 'machine'
                  ? { mode, change: machineChange() }
                  : { mode, profile: profile || undefined },
                { manual: true }
              )
            }
          />
        ) : undefined
      }
      canEdit={canEdit}
      profileError={profileError}
    />
  )
}

function InfisicalDialogFooter({
  saving,
  canEdit,
  canSave,
  onDisconnect
}: {
  saving: boolean
  canEdit: boolean
  canSave: boolean
  onDisconnect?: () => void
}) {
  const t = useTranslate()
  return (
    <DialogFooter
      start={
        onDisconnect ? (
          <Button
            type="button"
            size="sm"
            variant="ghost-muted-destructive"
            disabled={!canEdit}
            onClick={onDisconnect}
          >
            {t('settings.project.connectors.disconnect', 'Disconnect')}
          </Button>
        ) : undefined
      }
    >
      <DialogCancel variant="ghost" disabled={saving} />
      <Button type="submit" size="sm" disabled={!canSave}>
        {t('common.save', 'Save')}
      </Button>
    </DialogFooter>
  )
}
