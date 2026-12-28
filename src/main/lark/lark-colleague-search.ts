// Colleagues by name from the company directory, once the app may search it. Who can ask only: an
// assistant never picks whom to message from here.
import { BoundedMap } from '#shared/collections/bounded-map'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  LARK_FIND_COLLEAGUES_SCOPES,
  type ConnectorLarkPerson
} from '#shared/connector-bot-lark-contract'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { grantedLarkScopes } from './lark-send-permission'

export type LarkColleagueClient = Pick<LarkRestClient, 'authedGet' | 'authedPost'>

const SEARCH_PATH = '/open-apis/directory/v1/employees/search?employee_id_type=open_id'
const PAGE_SIZE = 50
// Someone is waiting on the list, which is shown without colleagues past this.
const SEARCH_WAIT_MS = 3_000
// Only a yes is kept, so an owner back from allowing it finds people on the next search.
const ALLOWED_TTL_MS = 15_000
const ALLOWED_WAIT_MS = 1_500

const [SEARCH_SCOPE, NAME_SCOPE] = LARK_FIND_COLLEAGUES_SCOPES
const WIDER_NAME_SCOPE = 'directory:employee.base.base:read'

const latestByApp = new BoundedMap<string, symbol>({ maxEntries: 100 })
const allowedByApp = new BoundedMap<string, { at: number; allowed: Promise<boolean | undefined> }>({
  maxEntries: 100
})

/** Undefined when Feishu/Lark didn't say. */
function mayFindColleagues(
  client: LarkColleagueClient,
  appId: string,
  now: number
): Promise<boolean | undefined> {
  const cached = allowedByApp.get(appId)
  if (cached && now - cached.at < ALLOWED_TTL_MS) {
    return cached.allowed
  }
  const granted = grantedLarkScopes(client, { maxRateLimitRetries: 0 })
  const allowed = withTimeout(granted, ALLOWED_WAIT_MS, undefined).then(
    (scopes) =>
      scopes && scopes.has(SEARCH_SCOPE) && (scopes.has(NAME_SCOPE) || scopes.has(WIDER_NAME_SCOPE))
  )
  allowedByApp.set(appId, { at: now, allowed })
  return allowed
}

function colleagueOf(raw: unknown): ConnectorLarkPerson[] {
  const base = asLarkRecord(asLarkRecord(raw)?.base_info)
  const openId = asLarkString(base?.employee_id)
  const name = asLarkString(asLarkRecord(asLarkRecord(base?.name)?.name)?.default_value)
  return openId && name ? [{ openId, name }] : []
}

/** `people` is null when Feishu/Lark refused or was slow: nobody found doesn't mean nobody is there. */
export async function findLarkColleagues(
  client: LarkColleagueClient,
  appId: string,
  query: string,
  now: number
): Promise<{ allowed?: boolean; people: ConnectorLarkPerson[] | null; hasMore: boolean }> {
  const turn = Symbol(appId)
  latestByApp.set(appId, turn)
  const allowed = await mayFindColleagues(client, appId, now)
  if (!allowed) {
    allowedByApp.delete(appId)
  }
  // One typed past during the check isn't sent: nobody waits for it any more.
  if (!allowed || !query || latestByApp.get(appId) !== turn) {
    return { allowed, people: allowed === false || !query ? [] : null, hasMore: false }
  }
  const body = {
    query,
    page_request: { page_size: PAGE_SIZE },
    required_fields: ['base_info.employee_id', 'base_info.name.name']
  }
  const sent = client
    .authedPost(SEARCH_PATH, body, { maxRateLimitRetries: 0, timeoutMs: SEARCH_WAIT_MS })
    .then((res) => asLarkRecord(res.data) ?? {})
  const data = await withTimeout(sent, SEARCH_WAIT_MS, null)
  if (!data) {
    allowedByApp.delete(appId) // It may have been taken back.
  }
  return {
    allowed,
    people: data && (Array.isArray(data.employees) ? data.employees.flatMap(colleagueOf) : []),
    hasMore: asLarkRecord(data?.page_response)?.has_more === true
  }
}
