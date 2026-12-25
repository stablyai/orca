import {
  dshGatewayConfigKey,
  normalizeDshLocalGateway,
  requireDshLocalGateway,
  type DshLocalGateway
} from '#shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

type SavedGateway = GlobalSettings['dshLocalGateway']

// Only an in-process, single-use approval can enable a route. A renderer can copy all JSON fields.
const approvals = new WeakMap<DshLocalGateway, SavedGateway>()

export async function prepareDshGatewayEdit(
  input: unknown,
  previous: SavedGateway,
  confirm?: (gateway: DshLocalGateway) => Promise<boolean>
): Promise<DshLocalGateway> {
  const gateway = Object.freeze(requireDshLocalGateway(input))
  if (gateway.enabled) {
    if (!(await confirm?.(gateway))) {
      throw new Error('DeepSeek Harness chat gateway was not approved.')
    }
    approvals.set(gateway, previous)
  }
  return gateway
}

export function applyDshGatewayEdit(input: SavedGateway, previous: SavedGateway): SavedGateway {
  const gateway = requireDshLocalGateway(input)
  if (!gateway.enabled) {
    return gateway
  }
  if (!input || !approvals.has(input) || approvals.get(input) !== previous) {
    throw new Error('DeepSeek Harness gateway approval is missing or out of date.')
  }
  approvals.delete(input)
  return { ...gateway, approvedChatTarget: dshGatewayConfigKey(gateway) }
}

// Older profiles saved the address without asking for permission to share chats with it.
export function loadDshGateway(input: SavedGateway): SavedGateway {
  const gateway = normalizeDshLocalGateway(input)
  if (!gateway?.enabled) {
    return gateway
  }
  const approvedChatTarget = dshGatewayConfigKey(gateway)
  return input?.approvedChatTarget === approvedChatTarget
    ? { ...gateway, approvedChatTarget }
    : { ...gateway, enabled: false }
}
