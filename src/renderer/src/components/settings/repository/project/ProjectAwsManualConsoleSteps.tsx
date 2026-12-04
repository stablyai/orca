import { ExternalLink } from 'lucide-react'
import {
  ORCA_CLOUD_OIDC_AUDIENCE,
  ORCA_CLOUD_OIDC_ISSUER
} from '../../../../../../shared/project/cloud/project-cloud-oidc-contract'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { ProjectAwsPolicySnippet } from './ProjectAwsPolicySnippet'

const AWS_IAM_PROVIDERS_URL = 'https://console.aws.amazon.com/iam/home#/identity_providers/create'
const AWS_IAM_ROLES_URL = 'https://console.aws.amazon.com/iam/home#/roles/create'

type ProjectAwsManualConsoleStepsProps = {
  accountAndOrgInputs: React.ReactNode
  kmsToggle: React.ReactNode
  roleArnInput: React.ReactNode
  trustPolicyJson: string
  permissionsPolicyJson: string
  trustHasPlaceholders: boolean
  permissionsHasPlaceholders: boolean
}

function StepNumber({ index }: { index: number }): React.JSX.Element {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs font-medium text-muted-foreground">
      {index}
    </span>
  )
}

function CopyableValueRow({
  label,
  value,
  copyLabel
}: {
  label: string
  value: string
  copyLabel: string
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
        <span className="truncate font-mono text-xs text-foreground">{value}</span>
      </div>
      <CopyTextButton text={value} label={copyLabel} />
    </div>
  )
}

export function ProjectAwsManualConsoleSteps({
  accountAndOrgInputs,
  kmsToggle,
  roleArnInput,
  trustPolicyJson,
  permissionsPolicyJson,
  trustHasPlaceholders,
  permissionsHasPlaceholders
}: ProjectAwsManualConsoleStepsProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <ol className="space-y-5">
      <li className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StepNumber index={1} />
            <span className="text-sm font-medium text-foreground">
              {t('settings.project.connectors.awsStep1', 'Add Orca as an identity provider')}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="link"
            onClick={() => void openSystemHttpLink(AWS_IAM_PROVIDERS_URL)}
          >
            {t('settings.project.connectors.openIam', 'Open IAM')}
            <ExternalLink className="size-3" />
          </Button>
        </div>

        <div className="space-y-1.5 pl-7">
          <CopyableValueRow
            label={t('settings.project.connectors.oidcProviderUrl', 'Provider URL')}
            value={ORCA_CLOUD_OIDC_ISSUER}
            copyLabel={t('settings.project.connectors.copyProviderUrl', 'Copy provider URL')}
          />
          <CopyableValueRow
            label={t('settings.project.connectors.oidcAudience', 'Audience')}
            value={ORCA_CLOUD_OIDC_AUDIENCE}
            copyLabel={t('settings.project.connectors.copyAudience', 'Copy audience')}
          />
        </div>
      </li>

      <li className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StepNumber index={2} />
            <span className="text-sm font-medium text-foreground">
              {t('settings.project.connectors.awsStep2', 'Create a role that trusts Orca')}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="link"
            onClick={() => void openSystemHttpLink(AWS_IAM_ROLES_URL)}
          >
            {t('settings.project.connectors.openIamRoles', 'Open IAM Roles')}
            <ExternalLink className="size-3" />
          </Button>
        </div>

        <div className="space-y-3 pl-7">
          {accountAndOrgInputs}

          <ProjectAwsPolicySnippet
            label={t('settings.project.connectors.trustPolicyLabel', 'Trust policy')}
            copyLabel={t('settings.project.connectors.copyTrustPolicy', 'Copy IAM trust policy')}
            json={trustPolicyJson}
            defaultOpen
            warningText={
              trustHasPlaceholders
                ? t(
                    'settings.project.connectors.trustPolicyPlaceholderWarning',
                    'Fill in AWS account ID and Orca org ID before copying.'
                  )
                : null
            }
          />

          <div className="space-y-2">
            <ProjectAwsPolicySnippet
              label={t('settings.project.connectors.permissionsPolicyLabel', 'Permissions policy')}
              copyLabel={t(
                'settings.project.connectors.copyPermissionsPolicy',
                'Copy permissions policy'
              )}
              json={permissionsPolicyJson}
              warningText={
                permissionsHasPlaceholders
                  ? t(
                      'settings.project.connectors.permissionsPlaceholderWarning',
                      'Fill in AWS account ID and region before copying.'
                    )
                  : null
              }
            />
            {kmsToggle}
          </div>
        </div>
      </li>

      <li className="space-y-2">
        <div className="flex items-center gap-2">
          <StepNumber index={3} />
          <span className="text-sm font-medium text-foreground">
            {t('settings.project.connectors.awsStep3', 'Paste the role ARN')}
          </span>
        </div>
        <div className="pl-7">{roleArnInput}</div>
      </li>
    </ol>
  )
}
