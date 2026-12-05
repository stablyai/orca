import { useState } from 'react'
import { Check } from 'lucide-react'
import type { ProjectAwsSecretsManagerConnector } from '../../../../../../shared/project/project-types'
import {
  extractAwsAccountIdFromRoleArn,
  isValidAwsAccountId
} from '../../../../../../shared/project/cloud/aws-secrets-permissions-policy'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../ui/tabs'
import { ProjectAwsCloudSetupSteps } from './ProjectAwsCloudSetupSteps'
import { AwsBrandIcon } from './SecretProviderIcons'

type ProjectAwsProviderDialogProps = {
  open: boolean
  projectId: string
  initialConfig?: ProjectAwsSecretsManagerConnector
  onOpenChange: (open: boolean) => void
  onSave: (config: ProjectAwsSecretsManagerConnector) => Promise<void>
  onDisconnect: () => Promise<void>
}

export function ProjectAwsProviderDialog({
  open,
  projectId,
  initialConfig,
  onOpenChange,
  onSave,
  onDisconnect
}: ProjectAwsProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [region, setRegion] = useState(initialConfig?.region ?? 'us-east-1')
  const [localProfile, setLocalProfile] = useState(initialConfig?.localProfile ?? '')
  const [roleArn, setRoleArn] = useState(initialConfig?.roleArn ?? '')
  const [accountId, setAccountId] = useState(
    () => extractAwsAccountIdFromRoleArn(initialConfig?.roleArn) ?? ''
  )
  const [orgId, setOrgId] = useState('')
  const [includeKmsDecrypt, setIncludeKmsDecrypt] = useState(false)
  const [activeTab, setActiveTab] = useState<'local' | 'cloud'>(() =>
    initialConfig?.enabled && !initialConfig.roleArn ? 'cloud' : 'local'
  )
  const [saving, setSaving] = useState(false)
  const [regionError, setRegionError] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const trimmedRegion = region.trim()
  const trimmedArn = roleArn.trim()
  const trimmedProfile = localProfile.trim()

  const localConfigured = Boolean(initialConfig?.enabled || trimmedProfile)
  const cloudConfigured = Boolean(extractAwsAccountIdFromRoleArn(trimmedArn))

  const verifyCommand = trimmedProfile
    ? `aws sts get-caller-identity --profile ${trimmedProfile}`
    : 'aws sts get-caller-identity'

  const handleSubmit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    if (!trimmedRegion) {
      setRegionError(t('settings.project.connectors.awsRequired', 'Provide an AWS region.'))
      return
    }
    if (trimmedArn && !extractAwsAccountIdFromRoleArn(trimmedArn)) {
      setActiveTab('cloud')
      requestAnimationFrame(() => document.getElementById('aws-role-arn')?.focus())
      return
    }
    const arnAccount = extractAwsAccountIdFromRoleArn(trimmedArn)
    if (arnAccount && isValidAwsAccountId(accountId) && arnAccount !== accountId.trim()) {
      setActiveTab('cloud')
      requestAnimationFrame(() => document.getElementById('aws-role-arn')?.focus())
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
        ...(trimmedArn ? { roleArn: trimmedArn } : {})
      })
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(error instanceof Error ? error.message : String(error))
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
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="list" scrollable busy={saving}>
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
              'settings.project.connectors.awsDialogDesc',
              'No long-lived AWS keys are saved in Orca.'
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

          <Tabs
            value={activeTab}
            onValueChange={(value) => setActiveTab(value === 'cloud' ? 'cloud' : 'local')}
          >
            <TabsList className="w-full" size="sm">
              <TabsTrigger value="local">
                {t('settings.project.secrets.localHost', 'This device')}
                {localConfigured ? <Check className="size-3 text-status-success" /> : null}
              </TabsTrigger>
              <TabsTrigger value="cloud">
                {t(
                  'settings.project.connectors.cloudSandboxesPreview',
                  'Cloud sandboxes · Preview'
                )}
                {cloudConfigured ? <Check className="size-3 text-status-success" /> : null}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="local" className="mt-2">
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  {t(
                    'settings.project.connectors.awsLocalHelp',
                    'Uses the aws CLI signed in on this machine.'
                  )}
                </p>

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
                      <code className="truncate font-mono text-xs text-foreground">
                        {verifyCommand}
                      </code>
                      <CopyTextButton
                        text={verifyCommand}
                        label={t(
                          'settings.project.connectors.copyVerifyCmd',
                          'Copy verify command'
                        )}
                      />
                    </div>
                  </div>
                </DialogDisclosure>
              </div>
            </TabsContent>

            <TabsContent value="cloud" className="mt-2">
              <ProjectAwsCloudSetupSteps
                projectId={projectId}
                region={region}
                accountId={accountId}
                orgId={orgId}
                roleArn={roleArn}
                includeKmsDecrypt={includeKmsDecrypt}
                disabled={saving}
                onAccountIdChange={(v) => {
                  setAccountId(v)
                  if (errorText) {
                    setErrorText(null)
                  }
                }}
                onOrgIdChange={setOrgId}
                onRoleArnChange={(v) => {
                  setRoleArn(v)
                  if (errorText) {
                    setErrorText(null)
                  }
                }}
                onIncludeKmsDecryptChange={setIncludeKmsDecrypt}
              />
            </TabsContent>
          </Tabs>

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
