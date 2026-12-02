import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { buildAwsOidcTrustPolicyJson } from '../../../../../../shared/project/cloud/project-cloud-oidc-contract'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'

type ProjectAwsOidcCopyButtonProps = {
  projectId: string
  roleArn?: string
}

function extractAwsAccountId(roleArn: string | undefined): string | undefined {
  if (!roleArn) {
    return undefined
  }
  const match = /^arn:aws(?:-[a-z]+)?:iam::(\d{12}):role\//.exec(roleArn.trim())
  return match?.[1]
}

export function ProjectAwsOidcCopyButton({
  projectId,
  roleArn
}: ProjectAwsOidcCopyButtonProps): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)

  const handleCopy = (): void => {
    const json = buildAwsOidcTrustPolicyJson({
      projectId,
      awsAccountId: extractAwsAccountId(roleArn)
    })
    void navigator.clipboard
      .writeText(json)
      .then(() => {
        setCopied(true)
        toast.success(
          t(
            'settings.project.connectors.trustPolicyCopied',
            'IAM trust policy copied — replace <YOUR_ORCA_ORG_ID> with your Orca organization ID before applying'
          )
        )
        setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => {
        toast.error(
          t('settings.project.connectors.trustPolicyCopyFailed', 'Could not copy IAM trust policy')
        )
      })
  }

  return (
    <Button type="button" size="xs" variant="ghost" onClick={handleCopy}>
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {t('settings.project.connectors.copyTrustPolicy', 'Copy IAM trust policy')}
    </Button>
  )
}
