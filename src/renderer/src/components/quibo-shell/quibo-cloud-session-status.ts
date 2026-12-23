import type { Translate } from '@/i18n/use-translate'
import type { QuiboCloudSessionStatus } from '../../../../shared/quibo/cloud-session'

export function cloudSessionStatusLabel(status: QuiboCloudSessionStatus, t: Translate): string {
  switch (status) {
    case 'branch':
      return t('quibo.shell.cloud.statusBranch', 'Branch pushed')
    case 'draft':
      return t('quibo.shell.cloud.statusDraft', 'Draft PR')
    case 'open':
      return t('quibo.shell.cloud.statusOpen', 'PR open')
    case 'merged':
      return t('quibo.shell.cloud.statusMerged', 'PR merged')
    case 'closed':
      return t('quibo.shell.cloud.statusClosed', 'PR closed')
    case 'unknown':
      return t('quibo.shell.cloud.statusUnknown', 'Unknown')
  }
}
