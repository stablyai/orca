import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { Bot } from '../../../../../../../shared/bot-types'
import { ORCHESTRATION_BOT_WORKER_LAUNCH_FALLBACK_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { formatDroppedInheritedLaunchWarning } from './launch/worker-launch-preferences'
import { botOfHome } from '../../../../../../bots/bot-home-membership'
import { botOfSession } from '../../../../../../bots/bot-session-tabs'
import { botWorkerStartPreferences } from '../../../../../../bots/bot-start-options'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import type { WorkerStartInput } from './worker-start-input'

type BotWorkerLaunchRuntime = Partial<
  Pick<
    OrcaRuntimeService,
    'bots' | 'lookAround' | 'requireStore' | 'resolveOrchestrationAgentLauncher'
  >
>

/**
 * Applies the originating bot's `workerLaunch` defaults when neither explicit `--model`/`--effort`
 * nor `--retry-of` inheritance supplied them, and only when the worker's agent matches the bot's
 * agent so a model id never crosses agents.
 */
export function withBotWorkerLaunchDefaults<T extends WorkerStartInput>(
  runtime: BotWorkerLaunchRuntime,
  db: OrchestrationDb,
  args: {
    params: T
    coordinator?: OrchestrationCallerIdentity | null
    callerSession?: OrchestrationEntryCaller
    helperCreator?: DispatchContextRow
  }
): T &
  Partial<
    Pick<
      WorkerStartInput,
      'model' | 'effort' | 'inheritedLaunchPreferences' | 'botWorkerLaunchFallback'
    >
  > {
  const { params } = args
  if (params.terminal || params.model !== undefined || params.effort !== undefined) {
    return params
  }
  if (args.callerSession?.kind === 'peer') {
    const fallback = params.botWorkerLaunchFallback
    if (
      !params.agent ||
      !fallback ||
      !matchesBotAgent(runtime, false, params.agent, fallback.agent)
    ) {
      return params
    }
    return {
      ...params,
      model: fallback.model,
      ...(fallback.effort ? { effort: fallback.effort } : {}),
      inheritedLaunchPreferences: 'bot'
    }
  }
  const deferredRemoteRetry = defersToRemoteOwnedRetry(db, params)
  if (!params.agent && !deferredRemoteRetry) {
    return params
  }
  const bot = resolveOriginatingBot(runtime, db, args)
  if (!bot?.workerLaunch) {
    return params
  }
  if (params.agent && !matchesBotAgent(runtime, Boolean(params.on), params.agent, bot.agent)) {
    return params
  }
  const preferences = botWorkerStartPreferences(() => runtime.requireStore?.().getSettings(), bot, {
    remote: Boolean(params.on)
  })
  if (!preferences) {
    return params
  }
  if (deferredRemoteRetry) {
    return {
      ...params,
      botWorkerLaunchFallback: {
        agent: bot.agent,
        model: preferences.model,
        ...(preferences.effort ? { effort: preferences.effort } : {})
      }
    }
  }
  return {
    ...params,
    model: preferences.model,
    ...(preferences.effort ? { effort: preferences.effort } : {}),
    inheritedLaunchPreferences: 'bot'
  }
}

/** Keeps `botWorkerLaunchFallback` only when the remote-owned peer advertises support; never promotes it to top-level preferences. */
export async function prepareRemoteOwnedBotLaunchFallback<
  T extends Pick<WorkerStartInput, 'botWorkerLaunchFallback'>
>(
  params: T,
  serverName: string,
  supportsCapability: (capability: string) => Promise<boolean>
): Promise<{ params: T; warning?: string }> {
  if (
    !params.botWorkerLaunchFallback ||
    (await supportsCapability(ORCHESTRATION_BOT_WORKER_LAUNCH_FALLBACK_RUNTIME_CAPABILITY))
  ) {
    return { params }
  }
  const { botWorkerLaunchFallback: dropped, ...rest } = params
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropping an optional field preserves the caller's parameter shape.
    params: rest as T,
    warning: formatDroppedInheritedLaunchWarning(
      dropped,
      `Connected server ${serverName} does not support bot worker launch fallbacks on retries.`,
      'bot'
    )
  }
}

/** A remote-owned retry's prior `model`/`effort` live on the remote server; injecting `model`/`effort`
 *  here would look like an explicit override there and defeat `--retry-of` inheritance. Carry the bot
 *  defaults as `botWorkerLaunchFallback` instead so the peer uses them only if the prior had none. */
function defersToRemoteOwnedRetry(
  db: OrchestrationDb,
  params: Pick<WorkerStartInput, 'on' | 'retryOf' | 'agent'>
): boolean {
  if (!params.on || !params.retryOf || db.getDispatchContextById(params.retryOf)) {
    return false
  }
  const remotePrior = getRemoteDispatch(db, params.retryOf)
  return Boolean(remotePrior && (!remotePrior.agent || remotePrior.agent === params.agent))
}

function resolveOriginatingBot(
  runtime: BotWorkerLaunchRuntime,
  db: OrchestrationDb,
  args: {
    callerSession?: OrchestrationEntryCaller
    coordinator?: OrchestrationCallerIdentity | null
    helperCreator?: DispatchContextRow
  }
): Bot | undefined {
  if (args.callerSession?.kind === 'peer') {
    return undefined
  }
  const bots = runtime.bots
  if (!bots || (typeof bots.enabled === 'function' && !bots.enabled())) {
    return undefined
  }
  const session = sessionCallerOf(args.callerSession)
  const direct = botOfHome(bots, session)
  if (direct) {
    return direct
  }
  const lookupSessionBot = (sessionId: string | null | undefined): Bot | undefined => {
    if (!sessionId) {
      return undefined
    }
    const bySession = botOfSession(bots, sessionId)
    if (bySession) {
      return bySession
    }
    const lookBotId = runtime.lookAround?.botOfLook?.(sessionId)
    return lookBotId ? bots.list().find((entry) => entry.id === lookBotId) : undefined
  }
  const fromSession = lookupSessionBot(session?.sessionId ?? args.coordinator?.orcaSessionId)
  if (fromSession) {
    return fromSession
  }
  if (!args.helperCreator) {
    return undefined
  }
  // Walk nested helper creators up to the root coordinator, matching startedForBot.
  const seen = new Set<string>()
  let id: string | null = args.helperCreator.id
  while (id && !seen.has(id) && seen.size < 100) {
    seen.add(id)
    const context = db.getDispatchContextById(id)
    if (!context) {
      return undefined
    }
    const creatorSession =
      context.creator_orca_session_id ??
      (context.creator_dispatch_id ? null : db.getRun(context.run_id)?.coordinator_orca_session_id)
    const found = lookupSessionBot(creatorSession)
    if (found) {
      return found
    }
    id = context.creator_dispatch_id
  }
  return undefined
}

function matchesBotAgent(
  runtime: Pick<BotWorkerLaunchRuntime, 'resolveOrchestrationAgentLauncher'>,
  remoteServer: boolean,
  workerAgent: string,
  botAgent: Bot['agent']
): boolean {
  if (workerAgent === botAgent) {
    return true
  }
  if (remoteServer || isTuiAgent(workerAgent)) {
    return false
  }
  try {
    return runtime.resolveOrchestrationAgentLauncher?.(workerAgent) === botAgent
  } catch {
    return false
  }
}
