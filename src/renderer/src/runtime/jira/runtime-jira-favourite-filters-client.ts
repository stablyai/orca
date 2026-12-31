import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import {
  parseJiraFavouriteFilterList,
  type JiraFavouriteFilterList
} from '../../../../shared/jira/jira-favourite-filters'
import { JiraFavouriteFilterParams } from '../../../../shared/rpc-contract/jira/jira-favourite-filter-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

export type JiraFavouriteFiltersResult =
  | { supported: false }
  | ({ supported: true } & JiraFavouriteFilterList)

const UNSUPPORTED_FAVOURITE_FILTERS = { supported: false } as const

export async function jiraListFavouriteFiltersForTarget(
  target: RuntimeClientTarget,
  siteId: string
): Promise<JiraFavouriteFiltersResult> {
  const args = JiraFavouriteFilterParams.parse({ siteId })
  if (target.kind === 'local' && !window.api.jira.listFavouriteFilters) {
    return UNSUPPORTED_FAVOURITE_FILTERS
  }
  let value: unknown
  try {
    value =
      target.kind === 'environment'
        ? await callRuntimeRpc<unknown>(target, 'jira.listFavouriteFilters', args, {
            timeoutMs: 30_000
          })
        : await window.api.jira.listFavouriteFilters(args)
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_228)) {
      return UNSUPPORTED_FAVOURITE_FILTERS
    }
    throw error
  }
  return { supported: true, ...parseJiraFavouriteFilterList(value, args.siteId) }
}
