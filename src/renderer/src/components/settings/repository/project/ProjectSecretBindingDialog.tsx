import { useSubmitAttempt } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import { Lock } from 'lucide-react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import type {
  InfisicalSecretReference,
  ProjectSecretProviderKind
} from '../../../../../../shared/project/secrets/project-secret-types'
import { InfisicalBindingInput } from '#shared/project/secrets/infisical-secret-schema'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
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
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'
import { PROJECT_ENV_NAME_RE } from './parse-dotenv-block'
import { ProjectSecretBindingFields } from './ProjectSecretBindingFields'
import type { SecretProviderDialogKind } from './ProjectSecretConnectorsSection'
import { AwsBrandIcon, InfisicalProviderIcon, OnePasswordBrandIcon } from './SecretProviderIcons'

export type SecretBindingSaveInput = Parameters<typeof window.api.projects.setSecretBinding>[0]

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>

const OP_REFERENCE_RE = /^op:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+/

type ProjectSecretBindingDialogProps = {
  open: boolean
  mode: 'create' | 'edit'
  projectId: string
  secretName?: string
  existingNames?: ReadonlySet<string>
  hostLabel: string
  isRemoteHost: boolean
  hasExistingBinding: boolean
  connectors?: ProjectSecretConnectorsConfig
  initialKind?: ProjectSecretProviderKind
  initialReference?: string
  initialInfisicalReference?: InfisicalSecretReference
  onOpenChange: (open: boolean) => void
  onSave: (args: { name: string; binding: SecretBindingSaveInput | null }) => Promise<void>
  onRequestProviderSetup: (provider: NonNullable<SecretProviderDialogKind>) => void
}

function toProviderKind(v?: string): SelectableSecretProviderKind {
  return v === 'aws-secrets-manager' || v === 'onepassword' || v === 'infisical' ? v : 'host-vault'
}

function splitAwsReference(ref: string | undefined): { secretId: string; jsonKey: string } {
  if (!ref) {
    return { secretId: '', jsonKey: '' }
  }
  const hashIdx = ref.lastIndexOf('#')
  if (hashIdx > 0 && hashIdx < ref.length - 1) {
    return { secretId: ref.slice(0, hashIdx), jsonKey: ref.slice(hashIdx + 1) }
  }
  return { secretId: ref, jsonKey: '' }
}

export function ProjectSecretBindingDialog({
  open,
  mode,
  projectId,
  secretName: initialSecretName = '',
  existingNames,
  hostLabel,
  isRemoteHost,
  hasExistingBinding,
  connectors,
  initialKind,
  initialReference,
  initialInfisicalReference,
  onOpenChange,
  onSave,
  onRequestProviderSetup
}: ProjectSecretBindingDialogProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const opConnected = connectors?.onepassword?.enabled === true
  const isCreate = mode === 'create'

  const defaultKind = toProviderKind(initialKind)

  const initialAws =
    defaultKind === 'aws-secrets-manager' ? splitAwsReference(initialReference) : null

  const [nameInput, setNameInput] = useState(initialSecretName)
  const [nameError, setNameError] = useState<string | null>(null)
  const [initialProviderKind] = useState(defaultKind)
  const [providerKind, setProviderKind] = useState(initialProviderKind)
  const [initialPrimaryInput] = useState(() => {
    if (defaultKind === 'aws-secrets-manager') {
      return initialAws?.secretId ?? ''
    }
    if (defaultKind === 'onepassword') {
      if (initialReference) {
        return initialReference
      }
      return connectors?.onepassword?.vault ? `op://${connectors.onepassword.vault}/` : ''
    }
    return ''
  })
  const [primaryInput, setPrimaryInput] = useState(initialPrimaryInput)
  const [revealValue, setRevealValue] = useState(false)
  const [initialAwsJsonKey] = useState(() => initialAws?.jsonKey ?? '')
  const [awsJsonKey, setAwsJsonKey] = useState(initialAwsJsonKey)
  const [awsRegion, setAwsRegion] = useState('')
  const [initialInfisical] = useState(() => ({
    secretKey: initialInfisicalReference?.secretKey ?? '',
    environment: initialInfisicalReference?.environment ?? '',
    path: initialInfisicalReference?.path ?? ''
  }))
  const [infisical, setInfisical] = useState(initialInfisical)
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const primaryInputRef = useRef<HTMLInputElement>(null)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () =>
      nameInput !== initialSecretName ||
      providerKind !== initialProviderKind ||
      primaryInput !== initialPrimaryInput ||
      awsJsonKey !== initialAwsJsonKey ||
      awsRegion !== '' ||
      infisical.secretKey !== initialInfisical.secretKey ||
      infisical.environment !== initialInfisical.environment ||
      infisical.path !== initialInfisical.path
  )

  const normalizedName = (isCreate ? nameInput : initialSecretName).trim().toUpperCase()

  const handleKindChange = (nextRaw: string): void => {
    if (!nextRaw) {
      return
    }
    const next = toProviderKind(nextRaw)
    if (next === providerKind) {
      return
    }
    setProviderKind(next)
    setRevealValue(false)
    setErrorText(null)
    if (next === 'onepassword') {
      setPrimaryInput(connectors?.onepassword?.vault ? `op://${connectors.onepassword.vault}/` : '')
    } else {
      setPrimaryInput('')
    }
  }

  const providerNeedsSetup =
    (providerKind === 'aws-secrets-manager' && !awsConnected) ||
    (providerKind === 'onepassword' && !opConnected) ||
    (providerKind === 'infisical' && !connectors?.infisical?.enabled)

  const trimmedPrimary = primaryInput.trim()
  const isWhitespaceOnly = primaryInput.length > 0 && trimmedPrimary.length === 0
  const opReferenceValid = providerKind !== 'onepassword' || OP_REFERENCE_RE.test(trimmedPrimary)
  const infisicalBinding =
    providerKind === 'infisical'
      ? InfisicalBindingInput.safeParse({
          projectId,
          name: normalizedName,
          kind: 'infisical',
          secretKey: infisical.secretKey.trim() || normalizedName,
          environment: infisical.environment.trim() || undefined,
          path: infisical.path.trim() || undefined
        })
      : undefined
  const hasValue = infisicalBinding
    ? infisicalBinding.success
    : trimmedPrimary.length > 0 && opReferenceValid
  const allowEmptyValue = isCreate && providerKind === 'host-vault' && primaryInput.length === 0
  const [attempted, setAttempted] = useSubmitAttempt(open)

  const handleSubmit = (event?: React.FormEvent): void => {
    event?.preventDefault()
    setAttempted(true)
    if (saving || providerNeedsSetup) {
      return
    }
    if (isCreate) {
      if (!normalizedName) {
        setNameError(t('forms.required', 'This field is required.'))
        return
      }
      if (!PROJECT_ENV_NAME_RE.test(normalizedName)) {
        setNameError(t('settings.project.env.invalidNameShort', 'Use A–Z, 0–9, and _'))
        return
      }
      if (existingNames?.has(normalizedName)) {
        setNameError(
          t('settings.project.secrets.duplicateName', '{{name}} already exists', {
            name: normalizedName
          })
        )
        return
      }
    }
    if (!hasValue && !allowEmptyValue) {
      return
    }

    setNameError(null)
    setSaving(true)
    setErrorText(null)

    const binding: SecretBindingSaveInput | null =
      infisicalBinding?.data ??
      (!hasValue
        ? null
        : providerKind === 'host-vault'
          ? { projectId, name: normalizedName, kind: 'host-vault', literalValue: primaryInput }
          : providerKind === 'aws-secrets-manager'
            ? {
                projectId,
                name: normalizedName,
                kind: 'aws-secrets-manager',
                secretId: trimmedPrimary,
                ...(awsJsonKey.trim() ? { jsonKey: awsJsonKey.trim() } : {}),
                ...(awsRegion.trim() ? { region: awsRegion.trim() } : {}),
                ...(connectors?.awsSecretsManager?.localProfile
                  ? { profile: connectors.awsSecretsManager.localProfile }
                  : {})
              }
            : {
                projectId,
                name: normalizedName,
                kind: 'onepassword',
                reference: trimmedPrimary,
                ...(connectors?.onepassword?.account
                  ? { account: connectors.onepassword.account }
                  : {})
              })

    void onSave({ name: normalizedName, binding }).then(
      () => {
        setSaving(false)
      },
      (error) => {
        setSaving(false)
        setErrorText(readIpcErrorDetail(error) ?? String(error))
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="form" busy={saving} scrollable onInteractOutside={guardOutsideDismiss}>
        <DialogHeader>
          <DialogTitle>
            {isCreate
              ? t('settings.project.secrets.addSecret', 'Add secret')
              : hasExistingBinding
                ? t('settings.project.secrets.editDialogTitle', 'Edit {{name}}', {
                    name: normalizedName
                  })
                : t('settings.project.secrets.setDialogTitle', 'Set {{name}}', {
                    name: normalizedName
                  })}
          </DialogTitle>
          <DialogDescription>
            {isRemoteHost
              ? t('settings.project.secrets.savedOnHost', 'Saved on {{host}}', { host: hostLabel })
              : t('settings.project.secrets.savedOnThisDevice', 'Saved on this device')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isCreate ? (
            <div className="space-y-1.5">
              <Label htmlFor="secret-name-input" variant="dialog-field">
                {t('settings.project.secrets.nameLabel', 'Name')}
              </Label>
              <Input
                id="secret-name-input"
                value={nameInput}
                autoFocus
                disabled={saving}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? 'secret-name-error' : undefined}
                onChange={(e) => {
                  setNameInput(e.target.value.toUpperCase())
                  if (nameError) {
                    setNameError(null)
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !hasValue && primaryInputRef.current) {
                    e.preventDefault()
                    primaryInputRef.current.focus()
                  }
                }}
                placeholder={t('settings.project.secrets.addPlaceholder', 'DATABASE_URL')}
                variant="code"
              />
              {nameError ? (
                <p id="secret-name-error" role="alert" className="text-2xs text-destructive">
                  {nameError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label id="secret-binding-source" variant="dialog-field">
              {t('settings.project.secrets.sourceShort', 'Source')}
            </Label>
            <ToggleGroup
              type="single"
              variant="segmented-pill"
              aria-labelledby="secret-binding-source"
              className="max-w-full flex-wrap"
              disabled={saving}
              value={providerKind}
              onValueChange={handleKindChange}
            >
              <ToggleGroupItem value="host-vault">
                <Lock className="size-3" />
                {t('settings.project.secrets.sourceValue', 'Value')}
              </ToggleGroupItem>
              <ToggleGroupItem value="aws-secrets-manager">
                <AwsBrandIcon className="h-3.5 w-5" />
                {t('settings.project.secrets.providerAws', 'AWS Secrets Manager')}
              </ToggleGroupItem>
              <ToggleGroupItem value="onepassword">
                <OnePasswordBrandIcon className="size-3.5" />
                {t('settings.project.secrets.providerOnePassword', '1Password')}
              </ToggleGroupItem>
              <ToggleGroupItem value="infisical">
                <InfisicalProviderIcon className="size-3.5" />
                {t('settings.project.infisical.title', 'Infisical')}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <ProjectSecretBindingFields
            isCreate={isCreate}
            providerKind={providerKind}
            normalizedName={normalizedName}
            connectors={connectors}
            primaryInput={primaryInput}
            primaryInputRef={primaryInputRef}
            revealValue={revealValue}
            awsJsonKey={awsJsonKey}
            awsRegion={awsRegion}
            infisical={infisical}
            infisicalIssues={attempted ? infisicalBinding?.error?.issues : undefined}
            onInfisicalChange={(field, value) => {
              setInfisical((prev) => ({ ...prev, [field]: value }))
              setErrorText(null)
            }}
            saving={saving}
            missing={attempted && !allowEmptyValue && !trimmedPrimary}
            isWhitespaceOnly={isWhitespaceOnly}
            opReferenceValid={opReferenceValid}
            onPrimaryInputChange={(next) => {
              setPrimaryInput(next)
              if (errorText) {
                setErrorText(null)
              }
            }}
            onSubmit={handleSubmit}
            onToggleReveal={() => setRevealValue((prev) => !prev)}
            onAwsJsonKeyChange={setAwsJsonKey}
            onAwsRegionChange={setAwsRegion}
            onRequestProviderSetup={onRequestProviderSetup}
          />

          {errorText ? <DialogError>{errorText}</DialogError> : null}

          <DialogFooter>
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={saving || providerNeedsSetup}>
              {isCreate
                ? t('settings.project.secrets.addSecret', 'Add secret')
                : t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
