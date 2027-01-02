import { setsEqual } from '#shared/collections/sets-equal'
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
// one or more replacement menus on this session. Elapsed time alone never invalidates a menu.
const PLUGIN_WAIT_MS = 5_000
const PROVIDER_UPDATE_GRACE_MS = 1_500
const UPDATE_SETTLE_MS = 500

function modelIds(configOptions: readonly SessionConfigOption[]): Set<string> | null {
  const next = acpSelectByCategory(configOptions, 'model')
  return next ? new Set(acpSelectChoices(next).map(({ value }) => value)) : null
}

export function watchOpenCodeListing(
  agent: string,
  connection: Partial<Pick<AcpAgentConnection, 'subscribe'>>,
  { sessionId, response }: AcpSessionStarted,
  elapsedMs: number
) {
  if (!isOpenCodeAgent(agent) || !connection.subscribe) {
    return undefined
  }
  const model = acpSelectByCategory(response.configOptions ?? [], 'model')
  let current = new Set(acpListedModels(model, response.models ?? null).map(({ id }) => id))
  let latest: SessionConfigOption[] | undefined
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = Date.now() + PROVIDER_UPDATE_GRACE_MS
  const { promise, resolve } = Promise.withResolvers<SessionConfigOption[] | undefined>()

  const done = (menu: SessionConfigOption[] | undefined): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    unsubscribe()
    resolve(menu)
  }

  const schedule = (delayMs: number): void => {
    if (settled) {
      return
    }
    clearTimeout(timer)
    const remaining = Math.min(delayMs, deadline - Date.now())
    if (remaining <= 0) {
      done(latest)
      return
    }
    timer = setTimeout(() => done(latest), remaining)
  }

  const unsubscribe = connection.subscribe((event) => {
    if (settled || event.kind !== 'known' || event.notification.sessionId !== sessionId) {
      return
    }
    const { update } = event.notification
    if (update.sessionUpdate !== 'config_option_update') {
      return
    }
    // Mode and effort changes resend the same models; catalog reloads change the ID set.
    const next = modelIds(update.configOptions)
    if (!next || next.size === 0 || setsEqual(current, next)) {
      return
    }
    current = next
    latest = update.configOptions
    schedule(UPDATE_SETTLE_MS)
  })

  if (elapsedMs >= PLUGIN_WAIT_MS) {
    schedule(PROVIDER_UPDATE_GRACE_MS)
  } else {
    // Let any update delivered in the same read as session/new land without adding a wait.
    queueMicrotask(() => {
      if (latest === undefined) {
        done(undefined)
      }
    })
  }

  return {
    menu: promise,
    finish: (): void => done(undefined)
  }
}
