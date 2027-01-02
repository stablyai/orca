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
import type { OpenCodeListingExpectation } from '../../opencode/model-launch/opencode-config-model-efforts'

// OpenCode 2 can answer session/new before plugin activation or async model transforms
// settle, then emit chained config_option_update menus (provider.updated -> model.updated).
const PLUGIN_WAIT_MS = 5_000
const PROVIDER_UPDATE_GRACE_MS = 1_500
const CONFIG_MISMATCH_GRACE_MS = 3_000
const UPDATE_SETTLE_MS = 500
const MAX_WAIT_MS = 5_000

function modelIdsFromConfigOptions(
  configOptions: readonly SessionConfigOption[]
): Set<string> | null {
  const next = acpSelectByCategory(configOptions, 'model')
  return next ? new Set(acpSelectChoices(next).map(({ value }) => value)) : null
}

function providerOf(modelId: string): string | undefined {
  const slash = modelId.indexOf('/')
  return slash > 0 ? modelId.slice(0, slash) : undefined
}

function openCodeMenuMatchesExpectation(
  modelIds: ReadonlySet<string>,
  expectation: OpenCodeListingExpectation | undefined
): boolean {
  if (!expectation) {
    return true
  }
  const providers = new Set<string>()
  for (const id of modelIds) {
    const provider = providerOf(id)
    if (provider) {
      providers.add(provider)
    }
  }
  for (const provider of expectation.expectedProviders) {
    if (!providers.has(provider)) {
      return false
    }
  }
  for (const provider of expectation.disabledProviders) {
    if (providers.has(provider)) {
      return false
    }
  }
  if (expectation.enabledProviders.size > 0) {
    for (const provider of providers) {
      if (!expectation.enabledProviders.has(provider)) {
        return false
      }
    }
  }
  return !expectation.configuredModel || modelIds.has(expectation.configuredModel)
}

export function watchOpenCodeListing(
  agent: string,
  connection: Partial<Pick<AcpAgentConnection, 'subscribe'>>,
  { sessionId, response }: AcpSessionStarted,
  elapsedMs: number,
  expectation?: OpenCodeListingExpectation,
  onUpdate?: (configOptions: SessionConfigOption[]) => void
) {
  if (!isOpenCodeAgent(agent) || !connection.subscribe) {
    return undefined
  }
  const model = acpSelectByCategory(response.configOptions ?? [], 'model')
  let currentIds = new Set(acpListedModels(model, response.models ?? null).map(({ id }) => id))
  let latestMenu: SessionConfigOption[] | undefined
  let settled = false
  let awaiting = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline = 0
  const { promise, resolve } = Promise.withResolvers<SessionConfigOption[] | undefined>()

  const isUnsatisfied = (): boolean => !openCodeMenuMatchesExpectation(currentIds, expectation)
  const initialWaitMs = (): number => {
    if (isUnsatisfied()) {
      return CONFIG_MISMATCH_GRACE_MS
    }
    if (elapsedMs >= PLUGIN_WAIT_MS) {
      return PROVIDER_UPDATE_GRACE_MS
    }
    if (expectation?.hasUserPlugins) {
      const hasConfigTargets =
        expectation.expectedProviders.size > 0 || Boolean(expectation.configuredModel)
      return hasConfigTargets ? UPDATE_SETTLE_MS : PROVIDER_UPDATE_GRACE_MS
    }
    return 0
  }

  const done = (menu: SessionConfigOption[] | undefined): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    timer = undefined
    unsubscribe()
    resolve(menu)
  }

  const schedule = (): void => {
    if (settled || !awaiting) {
      return
    }
    clearTimeout(timer)
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      done(latestMenu)
      return
    }
    const delay =
      latestMenu !== undefined
        ? isUnsatisfied()
          ? Math.min(CONFIG_MISMATCH_GRACE_MS, remaining)
          : Math.min(UPDATE_SETTLE_MS, remaining)
        : Math.min(initialWaitMs(), remaining)
    if (delay <= 0) {
      done(latestMenu)
      return
    }
    timer = setTimeout(() => done(latestMenu), delay)
  }

  const unsubscribe = connection.subscribe((event) => {
    if (settled || event.kind !== 'known' || event.notification.sessionId !== sessionId) {
      return
    }
    const { update } = event.notification
    if (update.sessionUpdate !== 'config_option_update') {
      return
    }
    // Mode and effort changes can resend the same models. Catalog reloads change the
    // model ID set (adding custom/plugin models or removing disabled providers).
    const nextIds = modelIdsFromConfigOptions(update.configOptions)
    if (!nextIds || nextIds.size === 0 || setsEqual(currentIds, nextIds)) {
      return
    }
    currentIds = nextIds
    latestMenu = update.configOptions
    onUpdate?.(update.configOptions)
    schedule()
  })

  return {
    wait: (): Promise<SessionConfigOption[] | undefined> => {
      if (settled) {
        return promise
      }
      awaiting = true
      deadline = Date.now() + MAX_WAIT_MS
      schedule()
      return promise
    },
    finish: (): void => done(latestMenu)
  }
}
