import { useMemo, useState } from 'react'
import { buildAwsOidcTrustPolicyJson } from '../../../../../../shared/project/cloud/project-cloud-oidc-contract'
import {
  buildAwsOidcCliSetupScript,
  buildAwsSecretsPermissionsPolicyJson,
  extractAwsAccountIdFromRoleArn,
  isValidAwsAccountId
} from '../../../../../../shared/project/cloud/aws-secrets-permissions-policy'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { Checkbox } from '../../../ui/checkbox'
import { DialogWarning } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'
import { ProjectAwsManualConsoleSteps } from './ProjectAwsManualConsoleSteps'

type ProjectAwsCloudSetupStepsProps = {
  projectId: string
  region: string
  accountId: string
  orgId: string
  roleArn: string
  includeKmsDecrypt: boolean
  disabled?: boolean
  onAccountIdChange: (value: string) => void
  onOrgIdChange: (value: string) => void
  onRoleArnChange: (value: string) => void
  onIncludeKmsDecryptChange: (checked: boolean) => void
}

function StepNumber({ index }: { index: number }): React.JSX.Element {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs font-medium text-muted-foreground">
      {index}
    </span>
  )
}

export function ProjectAwsCloudSetupSteps({
  projectId,
  region,
  accountId,
  orgId,
  roleArn,
  includeKmsDecrypt,
  disabled = false,
  onAccountIdChange,
  onOrgIdChange,
  onRoleArnChange,
  onIncludeKmsDecryptChange
}: ProjectAwsCloudSetupStepsProps): React.JSX.Element {
  const t = useTranslate()
  const [setupMethod, setSetupMethod] = useState<'cli' | 'console'>('cli')
  const trimmedAccount = accountId.trim()
  const trimmedOrg = orgId.trim()
  const trimmedArn = roleArn.trim()

  const accountInvalid = trimmedAccount.length > 0 && !isValidAwsAccountId(trimmedAccount)
  const orgInvalid = trimmedOrg === '*'
  const arnAccountId = extractAwsAccountIdFromRoleArn(trimmedArn)
  const arnInvalid = trimmedArn.length > 0 && !arnAccountId
  const arnAccountMismatch =
    Boolean(arnAccountId) && isValidAwsAccountId(trimmedAccount) && arnAccountId !== trimmedAccount

  const effectiveAccountId = isValidAwsAccountId(trimmedAccount) ? trimmedAccount : arnAccountId
  const safeOrgId = orgInvalid ? '' : trimmedOrg

  const trustPolicyJson = useMemo(
    () =>
      buildAwsOidcTrustPolicyJson({
        projectId,
        awsAccountId: effectiveAccountId,
        orgId: safeOrgId || undefined
      }),
    [projectId, effectiveAccountId, safeOrgId]
  )

  const permissionsPolicyJson = useMemo(
    () =>
      buildAwsSecretsPermissionsPolicyJson({
        region: region.trim() || undefined,
        awsAccountId: effectiveAccountId,
        includeKmsDecrypt
      }),
    [region, effectiveAccountId, includeKmsDecrypt]
  )

  const cliScript = useMemo(
    () =>
      buildAwsOidcCliSetupScript({
        projectId,
        region: region.trim() || undefined,
        awsAccountId: effectiveAccountId,
        orgId: safeOrgId || undefined,
        includeKmsDecrypt
      }),
    [projectId, region, effectiveAccountId, safeOrgId, includeKmsDecrypt]
  )

  const accountAndOrgInputs = (
    <div className="grid grid-cols-2 gap-2.5">
      <div className="space-y-1">
        <Label htmlFor="aws-account-id" variant="dialog-field">
          {t('settings.project.connectors.awsAccountIdLabel', 'AWS account ID')}
        </Label>
        <Input
          id="aws-account-id"
          inputMode="numeric"
          value={accountId}
          disabled={disabled}
          aria-invalid={accountInvalid}
          onChange={(e) => onAccountIdChange(e.target.value)}
          placeholder="123456789012"
          variant="code"
        />
        {accountInvalid ? (
          <p className="text-2xs text-destructive">
            {t('settings.project.connectors.awsAccountIdInvalid', 'Must be 12 digits.')}
          </p>
        ) : null}
      </div>
      <div className="space-y-1">
        <Label htmlFor="aws-orca-org-id" variant="dialog-field">
          {t('settings.project.connectors.orcaOrgIdLabel', 'Orca org ID')}
        </Label>
        <Input
          id="aws-orca-org-id"
          value={orgId}
          disabled={disabled}
          aria-invalid={orgInvalid}
          onChange={(e) => onOrgIdChange(e.target.value)}
          placeholder={t('settings.project.connectors.orcaOrgIdPlaceholder', 'org_…')}
          variant="code"
        />
        {orgInvalid ? (
          <p className="text-2xs text-destructive">
            {t('settings.project.connectors.orcaOrgIdWildcard', 'Wildcard * is not allowed.')}
          </p>
        ) : null}
      </div>
    </div>
  )

  const kmsToggle = (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <Checkbox
        checked={includeKmsDecrypt}
        disabled={disabled}
        onCheckedChange={(checked) => onIncludeKmsDecryptChange(checked === true)}
      />
      {t('settings.project.connectors.includeKmsDecrypt', 'Customer managed KMS key')}
    </label>
  )

  const roleArnInput = (
    <div className="space-y-1">
      <Input
        id="aws-role-arn"
        value={roleArn}
        disabled={disabled}
        aria-invalid={arnInvalid || arnAccountMismatch}
        onChange={(e) => {
          const nextArn = e.target.value
          onRoleArnChange(nextArn)
          if (!trimmedAccount) {
            const parsed = extractAwsAccountIdFromRoleArn(nextArn)
            if (parsed) {
              onAccountIdChange(parsed)
            }
          }
        }}
        placeholder={t(
          'settings.project.connectors.awsRoleArnPlaceholder',
          'arn:aws:iam::123456789012:role/orca-secrets-reader'
        )}
        variant="code"
      />
      {arnInvalid ? (
        <p className="text-2xs text-destructive">
          {t(
            'settings.project.connectors.awsRoleArnInvalid',
            'Enter a valid IAM role ARN (arn:aws:iam::<account>:role/<name>).'
          )}
        </p>
      ) : arnAccountMismatch ? (
        <p className="text-2xs text-destructive">
          {t(
            'settings.project.connectors.awsRoleArnMismatch',
            'Account {{arnAccount}} does not match the account above.',
            { arnAccount: arnAccountId }
          )}
        </p>
      ) : null}
    </div>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {t('settings.project.connectors.oidcSetupMethod', 'Setup method')}
        </span>
        <ToggleGroup
          type="single"
          variant="segmented-pill"
          value={setupMethod}
          onValueChange={(value) => {
            if (value === 'cli' || value === 'console') {
              setSetupMethod(value)
            }
          }}
        >
          <ToggleGroupItem value="cli">
            {t('settings.project.connectors.oidcMethodCli', 'Quick setup (aws CLI)')}
          </ToggleGroupItem>
          <ToggleGroupItem value="console">
            {t('settings.project.connectors.oidcMethodConsole', 'Manual (IAM Console)')}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {setupMethod === 'cli' ? (
        <ol className="space-y-4">
          <li className="space-y-2.5">
            <div className="flex items-center gap-2">
              <StepNumber index={1} />
              <span className="text-sm font-medium text-foreground">
                {t('settings.project.connectors.awsCliStep1', 'Scope to your AWS account and org')}
              </span>
            </div>
            <div className="space-y-2.5 pl-7">
              {accountAndOrgInputs}
              {kmsToggle}
            </div>
          </li>

          <li className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepNumber index={2} />
                <span className="text-sm font-medium text-foreground">
                  {t(
                    'settings.project.connectors.awsCliStep2',
                    'Run in your terminal (creates provider + role)'
                  )}
                </span>
              </div>
              <CopyTextButton
                text={cliScript}
                label={t('settings.project.connectors.copyCliScript', 'Copy setup script')}
              />
            </div>
            <div className="space-y-1.5 pl-7">
              <div className="rounded-lg border border-input bg-muted/25 px-3 py-2">
                <pre className="scrollbar-sleek max-h-40 overflow-y-auto whitespace-pre-wrap break-all font-mono text-2xs leading-relaxed text-foreground">
                  {cliScript}
                </pre>
              </div>
              {cliScript.includes('<YOUR_') ? (
                <DialogWarning>
                  {t(
                    'settings.project.connectors.trustPolicyPlaceholderWarning',
                    'Fill in AWS account ID and Orca org ID before copying.'
                  )}
                </DialogWarning>
              ) : null}
            </div>
          </li>

          <li className="space-y-2">
            <div className="flex items-center gap-2">
              <StepNumber index={3} />
              <span className="text-sm font-medium text-foreground">
                {t('settings.project.connectors.awsCliStep3', 'Paste the printed role ARN')}
              </span>
            </div>
            <div className="pl-7">{roleArnInput}</div>
          </li>
        </ol>
      ) : (
        <ProjectAwsManualConsoleSteps
          accountAndOrgInputs={accountAndOrgInputs}
          kmsToggle={kmsToggle}
          roleArnInput={roleArnInput}
          trustPolicyJson={trustPolicyJson}
          permissionsPolicyJson={permissionsPolicyJson}
          trustHasPlaceholders={trustPolicyJson.includes('<YOUR_')}
          permissionsHasPlaceholders={permissionsPolicyJson.includes('<YOUR_')}
        />
      )}
    </div>
  )
}
