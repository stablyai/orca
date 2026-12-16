import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getCoordinatorApprovalsTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.coordinatorApprovalsTitle',
    'Let coordinators approve worker permissions'
  )
}

/** With `host`, names the machine whose workers it applies to; search has no host, so it leaves that out. */
export function getCoordinatorApprovalsDescription(
  t: Translate = translate,
  host?: string
): string {
  return host === undefined
    ? t(
        'auto.components.settings.OrchestrationPane.coordinatorApprovalsDescription',
        'Coordinators can approve a request with a reason. You can still allow or deny it. The first answer counts.'
      )
    : t(
        'auto.components.settings.OrchestrationPane.coordinatorApprovalsDescriptionOnHost',
        'Coordinators can approve requests from workers on {{host}} with a reason. You can still allow or deny them. The first answer counts.',
        { host }
      )
}

export function getCoordinatorApprovalsSearchKeywords(): string[] {
  return searchKeywords([
    {
      key: 'auto.components.settings.orchestration.search.21c28ccdf7',
      fallback: 'coordinator'
    },
    {
      key: 'auto.components.settings.OrchestrationPane.coordinatorApprovalsKeywordApprove',
      fallback: 'approve'
    },
    {
      key: 'auto.components.settings.OrchestrationPane.coordinatorApprovalsKeywordPermission',
      fallback: 'permission'
    }
  ])
}
