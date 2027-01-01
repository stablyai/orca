import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isOpenCodeAgent } from '#shared/program-status/opencode-program-status'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import {
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from '../options/acp-select-choices'
import type { AcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'

// OpenCode 2 can end its five-second plugin wait with a built-in menu, then publish
// the provider menu on this session. Elapsed time alone never invalidates a menu.
const PLUGIN_WAIT_MS = 5_000
const PROVIDER_UPDATE_GRACE_MS = 1_500

export function watchOpenCodeListing(
  agent: string,
  connection: Partial<Pick<AcpAgentConnection, 'subscribe'>>,
  { sessionId, response }: AcpSessionStarted,
  elapsedMs: number
) {
  if (!isOpenCodeAgent(agent) || !connection.subscribe || elapsedMs < PLUGIN_WAIT_MS) {
    return undefined
  }
  const model = acpSelectByCategory(response.configOptions ?? [], 'model')
  const initial = new Set(acpListedModels(model, response.models ?? null).map(({ id }) => id))
  const { promise, resolve } = Promise.withResolvers<SessionConfigOption[] | undefined>()
  const unsubscribe = connection.subscribe((event) => {
    if (event.kind !== 'known' || event.notification.sessionId !== sessionId) {
      return
    }
    const { update } = event.notification
    if (update.sessionUpdate !== 'config_option_update') {
      return
    }
    // Mode and effort changes can resend the same models. A provider can add IDs
    // even when the replacement menu is smaller than the initial one.
    const next = acpSelectByCategory(update.configOptions, 'model')
    if (next && acpSelectChoices(next).some(({ value }) => !initial.has(value))) {
      resolve(update.configOptions)
    }
  })
  return {
    menu: withTimeout(promise, PROVIDER_UPDATE_GRACE_MS, undefined).finally(unsubscribe),
    finish: () => resolve(undefined)
  }
}
