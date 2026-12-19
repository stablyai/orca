import { toast } from 'sonner'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '../../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

type WorktreeReviewLink = Partial<{
  linkedPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
}>

type HostedReviewLookupLink = Partial<{
  linkedGitHubPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
}>

export type CreatedHostedReviewLink = {
  worktree: WorktreeReviewLink &
    WorkspaceAttachmentMutation & { linkedItems?: WorkspaceAttachment[] }
  lookup: HostedReviewLookupLink & { linkedGitCodePRUrl?: string }
}

export function resolveCreatedHostedReviewLink(
  provider: HostedReviewProvider,
  number: number,
  url: string,
  repoId: string
): CreatedHostedReviewLink {
  switch (provider) {
    case 'github':
      return { worktree: { linkedPR: number }, lookup: { linkedGitHubPR: number } }
    case 'gitlab':
      return { worktree: { linkedGitLabMR: number }, lookup: { linkedGitLabMR: number } }
    case 'azure-devops':
      return {
        worktree: { linkedAzureDevOpsPR: number },
        lookup: { linkedAzureDevOpsPR: number }
      }
    case 'gitcode':
      return {
        worktree: {
          linkedItemsBase: [],
          linkedItems: [{ provider, type: 'pr', number, url, repoId }]
        },
        lookup: { linkedGitCodePRUrl: url }
      }
    case 'gitea':
      return { worktree: { linkedGiteaPR: number }, lookup: { linkedGiteaPR: number } }
    case 'bitbucket':
      return { worktree: { linkedBitbucketPR: number }, lookup: { linkedBitbucketPR: number } }
    case 'unsupported':
      return { worktree: {}, lookup: {} }
  }
}

export type CreatedHostedReviewLinkOutcome = { ok: true } | { ok: false; error: string }

export function reportCreatedHostedReviewLinkSaveFailure(args: {
  provider: HostedReviewProvider
  number: number
  url: string
  worktreeId: string | null
  saveError?: string
}): { ok: false; error: string } {
  const copy = localizedHostedReviewCopy(resolveSupportedHostedReviewCopyProvider(args.provider))
  const message = translate(
    'hostedReview.createdLinkSaveFailed',
    '{{titleLabel}} #{{number}} was created ({{url}}), but Orca could not save the workspace link. Link it directly instead of creating another {{reviewLabel}}.',
    {
      titleLabel: copy.titleLabel,
      number: args.number,
      url: args.url,
      reviewLabel: copy.reviewLabel
    }
  )
  toast.warning(message, {
    ...(args.saveError ? { description: args.saveError } : {}),
    action: {
      label: translate(
        'auto.components.right.sidebar.SourceControl.812cb992ee',
        'Open on {{value0}}',
        { value0: copy.providerName }
      ),
      onClick: () => openAppHttpLink(args.url, { worktreeId: args.worktreeId })
    }
  })
  return { ok: false, error: message }
}
