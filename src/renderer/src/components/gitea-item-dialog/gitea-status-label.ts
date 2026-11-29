import { translate } from '@/i18n/i18n'
import type { GiteaActionStatus } from '../../../../shared/gitea/gitea-action-types'
import type {
  GiteaMergeMethod,
  GiteaPRCheck,
  GiteaPRFileStatus,
  GiteaPullRequestDetail
} from '../../../../shared/gitea/gitea-types'

export function giteaStatusLabel(
  status:
    | GiteaMergeMethod
    | GiteaPRCheck['state']
    | GiteaPRFileStatus
    | GiteaPullRequestDetail['state']
    | GiteaActionStatus
): string {
  const labels = {
    added: translate('gitea.status.added', 'Added'),
    modified: translate('gitea.status.modified', 'Modified'),
    deleted: translate('gitea.status.deleted', 'Deleted'),
    renamed: translate('gitea.status.renamed', 'Renamed'),
    copied: translate('gitea.status.copied', 'Copied'),
    changed: translate('gitea.status.changed', 'Changed'),
    open: translate('gitea.status.open', 'Open'),
    closed: translate('gitea.status.closed', 'Closed'),
    merged: translate('gitea.status.merged', 'Merged'),
    draft: translate('gitea.status.draft', 'Draft'),
    pending: translate('gitea.status.pending', 'Pending'),
    success: translate('gitea.status.success', 'Success'),
    failure: translate('gitea.status.failure', 'Failure'),
    error: translate('gitea.status.error', 'Error'),
    cancelled: translate('gitea.status.cancelled', 'Cancelled'),
    skipped: translate('gitea.status.skipped', 'Skipped'),
    running: translate('gitea.status.running', 'Running'),
    warning: translate('gitea.status.warning', 'Warning'),
    merge: translate('gitea.status.merge', 'Merge'),
    squash: translate('gitea.status.squash', 'Squash and merge'),
    rebase: translate('gitea.status.rebase', 'Rebase and merge')
  }
  return labels[status]
}
