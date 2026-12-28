// Colleagues by name from the company directory, once the app may search it. Who can ask only: an
// assistant never picks whom to message from here.
import { BoundedMap } from '#shared/collections/bounded-map'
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
// Short, so an owner back from allowing it finds people without reopening the picker.
const ALLOWED_TTL_MS = 15_000

const [SEARCH_SCOPE, NAME_SCOPE] = LARK_FIND_COLLEAGUES_SCOPES
const WIDER_NAME_SCOPE = 'directory:employee.base.base:read'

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
  const allowed = grantedLarkScopes(client).then(
    (scopes) =>
      scopes &&
      scopes.has(SEARCH_SCOPE) &&
      (scopes.has(NAME_SCOPE) || scopes.has(WIDER_NAME_SCOPE)),
    () => undefined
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

/** `people` is null when nothing was searched, or Feishu/Lark refused or was slow. */
export async function findLarkColleagues(
  client: LarkColleagueClient,
  appId: string,
  query: string,
  now: number
): Promise<{ allowed?: boolean; people: ConnectorLarkPerson[] | null; hasMore: boolean }> {
  const allowed = await mayFindColleagues(client, appId, now)
  if (!allowed || !query) {
    return { allowed, people: null, hasMore: false }
  }
  const body = {
    query,
    page_request: { page_size: PAGE_SIZE },
    required_fields: ['base_info.employee_id', 'base_info.name.name']
  }
  const data = await client
    .authedPost(SEARCH_PATH, body, { maxRateLimitRetries: 0, timeoutMs: SEARCH_WAIT_MS })
    .then(
      (res) => asLarkRecord(res.data),
      () => null
    )
  return {
    allowed,
    people: Array.isArray(data?.employees) ? data.employees.flatMap(colleagueOf) : null,
    hasMore: asLarkRecord(data?.page_response)?.has_more === true
  }
}
