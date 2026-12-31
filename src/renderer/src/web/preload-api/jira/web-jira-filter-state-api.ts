import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  JIRA_SAVED_FILTER_RUNTIME_CAPABILITY,
  JIRA_SAVED_FILTER_UPDATE_REQUIRED
} from '../../../../../shared/jira/jira-saved-filter-capability'
import {
  JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
  JIRA_STATUS_FILTER_UPDATE_REQUIRED
} from '../../../../../shared/jira/jira-quick-filters'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'

type WebJiraFilterStateApi = Pick<
  NonNullable<Partial<PreloadApi>['ui']>,
  'getJiraQuickFilters' | 'setJiraQuickFilters' | 'getJiraSavedFilters' | 'mutateJiraSavedFilters'
>

const JIRA_FILTER_TIMEOUT_MS = 15_000

/** Calls the active host only when it advertises the method, so an older host reports "update required" instead of failing generically. */
async function callJiraFilterMethod<Method extends TypedReplyMethod>(
  capability: RuntimeCapability,
  updateRequired: string,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>>
): Promise<RpcResultByMethod[Method]>
async function callJiraFilterMethod(
  capability: RuntimeCapability,
  updateRequired: string,
  method: string,
  params?: unknown
): Promise<unknown> {
  const environmentId = requireActiveEnvironment().id
  const status = await getRemoteRuntimeStatus()
  // Why: the capability verdict belongs to the probed host; never send to a host switched in mid-probe.
  assertActiveEnvironment(environmentId)
  if (!status.capabilities?.includes(capability)) {
    throw new Error(updateRequired)
  }
  return callRuntimeResult<unknown>(method, params, JIRA_FILTER_TIMEOUT_MS)
}

/** Jira filter state lives on the paired host, which is the web client's local execution target. */
export function createWebJiraFilterStateApi(): WebJiraFilterStateApi {
  return {
    getJiraQuickFilters: () =>
      callJiraFilterMethod(
        JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
        JIRA_STATUS_FILTER_UPDATE_REQUIRED,
        'ui.getJiraQuickFilters'
      ),
    setJiraQuickFilters: (state) =>
      callJiraFilterMethod(
        JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
        JIRA_STATUS_FILTER_UPDATE_REQUIRED,
        'ui.setJiraQuickFilters',
        state
      ),
    getJiraSavedFilters: () =>
      callJiraFilterMethod(
        JIRA_SAVED_FILTER_RUNTIME_CAPABILITY,
        JIRA_SAVED_FILTER_UPDATE_REQUIRED,
        'ui.getJiraSavedFilters'
      ),
    mutateJiraSavedFilters: (mutation) =>
      callJiraFilterMethod(
        JIRA_SAVED_FILTER_RUNTIME_CAPABILITY,
        JIRA_SAVED_FILTER_UPDATE_REQUIRED,
        'ui.mutateJiraSavedFilters',
        mutation
      )
  }
}
