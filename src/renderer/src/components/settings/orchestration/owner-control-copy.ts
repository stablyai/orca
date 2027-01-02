import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getOwnerControlTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.ownerControlTitle',
    'Let a local program answer chat permissions'
  )
}

export function getOwnerControlDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.ownerControlDescription',
    'Turning this on copies a key to your clipboard for a minute, once. A program on the host that has the key can list, allow and deny chat permission requests. Keep it where your agents cannot read it. Turning it off cancels the key.'
  )
}

export function getOwnerControlSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.OrchestrationPane.ownerControlKeywordKey', 'owner control key'],
    ['auto.components.settings.OrchestrationPane.coordinatorApprovalsKeywordApprove', 'approve']
  ])
}
