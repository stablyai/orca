import React from 'react'
import { LoaderCircle, ThumbsUp, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { HostedReviewApproval } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { GitLabApprovalChange } from './hosted-review-gitlab-actions'

function approvalProgressLabel(approval: HostedReviewApproval, t: Translate): string | null {
  const { approvalsRequired: required, approvalsLeft: left, approvedCount } = approval
  if (required > 0 && left > 0) {
    return t(
      'auto.components.right.sidebar.GitLabApprovalAction.progress',
      '{{given}} of {{required}} approvals',
      { given: Math.max(0, required - left), required }
    )
  }
  if (required > 0 || approvedCount > 0) {
    return t('auto.components.right.sidebar.GitLabApprovalAction.approved', 'Approved')
  }
  return null
}

export function GitLabApprovalProgress({
  approval
}: {
  approval: HostedReviewApproval | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const label = approval ? approvalProgressLabel(approval, t) : null
  return label ? <p className="text-[11px] text-muted-foreground">{label}</p> : null
}

export function GitLabApprovalButton({
  approval,
  headSha,
  disabled,
  pending,
  onApprovalChange
}: {
  approval: HostedReviewApproval | undefined
  headSha: string | undefined
  disabled: boolean
  pending: boolean
  onApprovalChange: (change: GitLabApprovalChange) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const action = approval?.userHasApproved
    ? 'unapprove'
    : // An approval must name the commit it is for.
      approval?.userCanApprove && headSha
      ? 'approve'
      : null
  if (!action) {
    return null
  }
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      className="ml-1.5 shrink-0"
      disabled={disabled}
      onClick={() => onApprovalChange(action)}
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : action === 'approve' ? (
        <ThumbsUp className="size-3.5" />
      ) : (
        <Undo2 className="size-3.5" />
      )}
      {action === 'approve'
        ? t('auto.components.right.sidebar.GitLabApprovalAction.approve', 'Approve')
        : t('auto.components.right.sidebar.GitLabApprovalAction.revoke', 'Revoke approval')}
    </Button>
  )
}
