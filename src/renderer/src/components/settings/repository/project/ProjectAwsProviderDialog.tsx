import { useState } from 'react'
import type { ProjectAwsSecretsManagerConnector } from '#shared/project/project-types'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ProjectSecretProviderDialog } from './ProjectSecretProviderDialog'
import { AwsBrandIcon } from './SecretProviderIcons'
import { useSecretProviderRequest } from './use-secret-provider-request'

type ProjectAwsProviderDialogProps = {
  open: boolean
  initialConfig?: ProjectAwsSecretsManagerConnector
  onOpenChange: (open: boolean) => void
  onSave: (config: ProjectAwsSecretsManagerConnector) => Promise<void>
  onDisconnect: () => Promise<void>
}

export function ProjectAwsProviderDialog({
  open,
  initialConfig,
  onOpenChange,
  onSave,
  onDisconnect
}: ProjectAwsProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [initialRegion] = useState(initialConfig?.region ?? 'us-east-1')
  const [initialProfile] = useState(initialConfig?.localProfile ?? '')
  const [region, setRegion] = useState(initialRegion)
  const [localProfile, setLocalProfile] = useState(initialProfile)
  const [regionError, setRegionError] = useState<string | null>(null)
  const { saving, errorText, run } = useSecretProviderRequest()

  const trimmedRegion = region.trim()
  const trimmedProfile = localProfile.trim()
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => region !== initialRegion || localProfile !== initialProfile
  )

  const verifyCommand = trimmedProfile
    ? `aws sts get-caller-identity --profile ${trimmedProfile}`
    : 'aws sts get-caller-identity'

  const handleSubmit = (): void => {
    if (!trimmedRegion) {
      setRegionError(t('settings.project.connectors.awsRequired', 'Provide an AWS region.'))
      return
    }
    setRegionError(null)
    void run(() =>
      onSave({
        enabled: true,
        region: trimmedRegion,
        ...(trimmedProfile ? { localProfile: trimmedProfile } : {}),
        ...(initialConfig?.roleArn ? { roleArn: initialConfig.roleArn } : {})
      })
    )
  }

  return (
    <ProjectSecretProviderDialog
      open={open}
      saving={saving}
      errorText={errorText}
      connected={initialConfig?.enabled}
      title={
        <>
          <AwsBrandIcon className="h-4 w-6 text-foreground/85" />
          {initialConfig?.enabled
            ? t('settings.project.connectors.awsTitle', 'AWS Secrets Manager')
            : t('settings.project.connectors.connectAwsTitle', 'Connect AWS Secrets Manager')}
        </>
      }
      description={t(
        'settings.project.connectors.awsLocalHelp',
        'Uses the aws CLI signed in on this machine.'
      )}
      verifyHelp={t(
        'settings.project.connectors.awsVerifyHelp',
        'Run this in a terminal to confirm the AWS CLI is signed in:'
      )}
      verifyCommand={verifyCommand}
      onOpenChange={onOpenChange}
      onInteractOutside={guardOutsideDismiss}
      onSubmit={handleSubmit}
      onDisconnect={() => void run(onDisconnect)}
    >
      <div className="space-y-1.5">
        <Label htmlFor="aws-provider-region" variant="dialog-field">
          {t('settings.project.connectors.awsRegionShort', 'Region')}
        </Label>
        <Input
          id="aws-provider-region"
          value={region}
          autoFocus
          disabled={saving}
          aria-invalid={Boolean(regionError)}
          onChange={(e) => {
            setRegion(e.target.value)
            if (regionError) {
              setRegionError(null)
            }
          }}
          placeholder={t('settings.project.connectors.awsRegionPlaceholder', 'us-east-1')}
          variant="code"
        />
        {regionError ? <p className="text-2xs text-destructive">{regionError}</p> : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="aws-provider-profile" variant="dialog-field">
          {t('settings.project.connectors.awsProfileShort', 'Profile (optional)')}
        </Label>
        <Input
          id="aws-provider-profile"
          value={localProfile}
          disabled={saving}
          onChange={(e) => setLocalProfile(e.target.value)}
          placeholder={t('settings.project.connectors.awsProfilePlaceholder', 'default')}
          variant="code"
        />
      </div>
    </ProjectSecretProviderDialog>
  )
}
