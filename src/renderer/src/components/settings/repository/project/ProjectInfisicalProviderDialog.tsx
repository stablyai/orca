import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import { InfisicalHostAuthSelectionSchema } from '#shared/project/secrets/infisical-secret-schema'
import { sameInfisicalConnector } from '#shared/project/secrets/infisical-connector-config'
import type {
  InfisicalHostAuthSelection,
  InfisicalHostAuthState,
  InfisicalConnectionResult,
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
import type { RpcParams } from '#shared/rpc-contract/rpc-params-catalog.generated'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  InfisicalAuthFields,
  InfisicalMachineFields,
  infisicalVerificationFailures,
  machineTokenError,
  type MachineAction
} from './ProjectInfisicalConnectionFields'
import {
  InfisicalScopeFields,
  InfisicalScopeWarning,
  initialInfisicalFields,
  useInfisicalScopeValidation,
  validInfisicalInstance
} from './ProjectInfisicalScopeFields'

type Connection = RpcParams<'project.verifyInfisicalAuth'>['connection']
type MachineChange = Extract<Connection, { mode: 'machine' }>['change']

type Props = {
  initialConfig?: ProjectInfisicalConnector
  initialAuth?: InfisicalHostAuthState
  machineStatus?: InfisicalMachineAuthStatus
  onVerify?: (
    connection: Connection,
    background: boolean,
    signal: AbortSignal
  ) => Promise<InfisicalConnectionResult>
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

function useInfisicalConnection(
  initial: ReturnType<typeof initialInfisicalFields>,
  machineStatus: Props['machineStatus'],
  onVerify: Props['onVerify']
) {
  const [discovered, setDiscovered] = useState('')
  const [choices, setChoices] = useState<string[]>()
  const [result, setResult] = useState<InfisicalConnectionResult>()
  const [verifying, setVerifying] = useState(false)
  const [tokenEdited, setTokenEdited] = useState(false)
  const initialAction =
    machineStatus?.source === 'stored'
      ? machineStatus.storedInactive
        ? 'replace'
        : 'keep'
      : machineStatus?.source !== 'none' && machineStatus?.environmentAvailable
        ? 'environment'
        : 'replace'
  const [machineAction, setMachineAction] = useState<MachineAction>(initialAction)
  const desiredDomain =
    machineStatus?.storedDomain ?? machineStatus?.environmentDomain ?? 'https://app.infisical.com'
  const initialDomain = validInfisicalInstance(desiredDomain, machineStatus?.trustedDomain)
    ? desiredDomain
    : ''
  const [domain, setDomain] = useState(initialDomain)
  const tokenInput = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const controller = useRef<AbortController | null>(null)
  function clearVerification(pendingOnly = false) {
    if (pendingOnly && !controller.current) {
      return
    }
    sequence.current++
    controller.current?.abort()
    controller.current = null
    setVerifying(false)
    setResult(undefined)
  }
  function machineChange(): MachineChange {
    return machineAction === 'replace'
      ? { action: 'replace', domain, token: tokenInput.current?.value ?? '' }
      : { action: machineAction }
  }
  async function verify(
    connection: Connection,
    options?: { background?: boolean; manual?: boolean }
  ) {
    if (!onVerify || (options?.manual && controller.current)) {
      return
    }
    const status = machineTokenError(connection.mode === 'machine' ? connection.change : undefined)
    if (status) {
      clearVerification()
      setResult({ status })
      return
    }
    const id = ++sequence.current
    controller.current?.abort()
    controller.current = new AbortController()
    if (connection.mode === 'cli-session' && !connection.profile) {
      setDiscovered('')
    }
    setResult(undefined)
    setVerifying(true)
    let next: InfisicalConnectionResult
    try {
      next = await onVerify(connection, Boolean(options?.background), controller.current.signal)
    } catch {
      next = { status: 'unavailable' }
    }
    if (sequence.current !== id) {
      return
    }
    controller.current = null
    setResult(next)
    setVerifying(false)
    if (connection.mode === 'cli-session') {
      setDiscovered(next.profile ?? '')
      if (next.profiles) {
        setChoices(next.profiles)
      }
    }
  }
  const discoverOnOpen = useEffectEvent(() => {
    if (initial.mode === 'cli-session') {
      verify({ mode: 'cli-session', profile: initial.profile || undefined }, { background: true })
    }
  })
  const cancelOnClose = useEffectEvent(() => {
    sequence.current++
    controller.current?.abort()
    controller.current = null
  })
  useEffect(() => {
    discoverOnOpen()
    return () => cancelOnClose()
  }, [])

  return {
    discovered,
    choices,
    result,
    setResult,
    verifying,
    tokenEdited,
    setTokenEdited,
    initialAction,
    initialDomain,
    machineAction,
    setMachineAction,
    domain,
    setDomain,
    tokenInput,
    clearVerification,
    machineChange,
    verify
  }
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
  const {
    discovered,
    choices,
    result,
    setResult,
    verifying,
    tokenEdited,
    setTokenEdited,
    initialAction,
    initialDomain,
    machineAction,
    setMachineAction,
    domain,
    setDomain,
    tokenInput,
    clearVerification,
    machineChange,
    verify
  } = useInfisicalConnection(initial, machineStatus, onVerify)
  const [projectId, setProjectId] = useState(initial.projectId)
  const [environment, setEnvironment] = useState(initial.environment)
  const [path, setPath] = useState(initial.path)
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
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

  const persist = async (action: () => Promise<void>, failure: string): Promise<void> => {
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
              'All hosts share the project, environment, and folder. Each host signs in separately.'
            )}
          </DialogDescription>
        </DialogHeader>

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
          <div className="space-y-1">
            <Label htmlFor="infisical-auth-host" variant="dialog-field">
              {t('settings.project.infisical.authHost', 'Host')}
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
            managed={Boolean(onVerify)}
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
                  onDomain={(next) => {
                    clearVerification()
                    setDomain(next)
                    if (tokenInput.current) {
                      tokenInput.current.value = ''
                    }
                    setTokenEdited(false)
                  }}
                  onTokenEdit={() => {
                    clearVerification()
                    setTokenEdited(true)
                  }}
                />
              ) : undefined
            }
            feedback={
              onVerify ? (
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
            <Button
              type="submit"
              size="sm"
              disabled={
                !canEdit ||
                requiresNewToken ||
                (Boolean(machineStatus) &&
                  mode === 'machine' &&
                  machineAction === 'replace' &&
                  !domain) ||
                requiresVerifiedSession
              }
            >
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
