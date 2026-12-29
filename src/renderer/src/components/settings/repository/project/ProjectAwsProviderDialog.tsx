import { useState } from 'react'
import type { ProjectAwsSecretsManagerConnector } from '../../../../../../shared/project/project-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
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
import { DialogCancel, DialogDisclosure, DialogError } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { AwsBrandIcon } from './SecretProviderIcons'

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
  const initialRegion = initialConfig?.region ?? 'us-east-1'
  const initialProfile = initialConfig?.localProfile ?? ''
  const [region, setRegion] = useState(initialRegion)
  const [localProfile, setLocalProfile] = useState(initialProfile)
  const [saving, setSaving] = useState(false)
  const [regionError, setRegionError] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const trimmedRegion = region.trim()
  const trimmedProfile = localProfile.trim()
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => region !== initialRegion || localProfile !== initialProfile
  )

  const verifyCommand = trimmedProfile
    ? `aws sts get-caller-identity --profile ${trimmedProfile}`
    : 'aws sts get-caller-identity'

  const handleSubmit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    if (!trimmedRegion) {
      setRegionError(t('settings.project.connectors.awsRequired', 'Provide an AWS region.'))
      return
    }
    setRegionError(null)
    setErrorText(null)
    setSaving(true)
    try {
      await onSave({
        enabled: true,
        region: trimmedRegion,
        ...(trimmedProfile ? { localProfile: trimmedProfile } : {}),
        ...(initialConfig?.roleArn ? { roleArn: initialConfig.roleArn } : {})
      })
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(errorMessage(error))
    }
  }

  const handleDisconnect = async (): Promise<void> => {
    setSaving(true)
    setErrorText(null)
    try {
      await onDisconnect()
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(errorMessage(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        size="form"
        busy={saving}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <AwsBrandIcon className="h-4 w-6 text-foreground/85" />
              {initialConfig?.enabled
                ? t('settings.project.connectors.awsTitle', 'AWS Secrets Manager')
                : t('settings.project.connectors.connectAwsTitle', 'Connect AWS Secrets Manager')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.project.connectors.awsLocalHelp',
              'Uses the aws CLI signed in on this machine.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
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

          <DialogDisclosure
            variant="plain"
            status="muted"
            label={t('settings.project.connectors.verifyCliLabel', 'Verify CLI connection')}
          >
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.project.connectors.awsVerifyHelp',
                  'Run this in a terminal to confirm the AWS CLI is signed in:'
                )}
              </p>
              <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
                <code className="truncate font-mono text-xs text-foreground">{verifyCommand}</code>
                <CopyTextButton
                  text={verifyCommand}
                  label={t('settings.project.connectors.copyVerifyCmd', 'Copy verify command')}
                />
              </div>
            </div>
          </DialogDisclosure>

          {errorText ? <DialogError>{errorText}</DialogError> : null}

          <DialogFooter
            start={
              initialConfig?.enabled ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted-destructive"
                  disabled={saving}
                  onClick={() => void handleDisconnect()}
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
