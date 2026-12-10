import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import type { Bot } from '../../../../../../../shared/bot-types'
import { botAutomationSetup, botOnSetup } from '../../../../../../../shared/bots/bot-agent-setup'
import { botHomes } from '../../../../../../../shared/bots/bot-home-of'
import { botLaunchSeedOptions } from '../../../../../../../shared/bots/bot-launch'
import { botHomeRootOf } from '../../../../../../bots/bot-home-chat-name'
import { botOfHome } from '../../../../../../bots/bot-home-membership'
import { botSessionAgent } from '../../../../../../bots/bot-preamble'
import { botOfSession } from '../../../../../../bots/bot-session-tabs'
import { botEffectiveLaunchOptions } from '../../../../../../bots/bot-start-options'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { createCanonicalSessionResolver } from '../../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import {
  createWorkerLaunchReceipt,
  parseRecordedWorkerLaunchOptions,
  resolveWorkerLaunchPreferences,
  type ResolvedWorkerLaunchPreferences
} from './launch/worker-launch-preferences'
import { findOriginSessionOfDispatch } from './worker-keep-open-default'
import type { InheritedWorkerLaunchPreferences } from './worker-start-input'

type BotLaunchDefaultsRuntime = Pick<OrcaRuntimeService, 'bots'> &
  Partial<
    Pick<
      OrcaRuntimeService,
      | 'requireStore'
      | 'resolveOrchestrationAgentLauncher'
      | 'listAutomationsForScope'
      | 'listAutomationRunsByAutomation'
    >
  >

type BotDefaultableParams = {
  on?: string
  terminal?: string
  agent?: string
  model?: string
  effort?: string
  inheritedLaunchPreferences?: InheritedWorkerLaunchPreferences
  botSeedOptions?: Readonly<Record<string, string>>
}

export type BotTerminalLaunchResolution = ResolvedWorkerLaunchPreferences

/** Resolves CLI `--model`/`--effort` when a bot-seeded worker runs in or downgrades to a terminal. */
export function resolveBotTerminalLaunchPreferences(args: {
  agent: TuiAgent
  createsWorktree: boolean
  openCodeModelLaunchSupported?: boolean
  botSeedOptions: Readonly<Record<string, string>> | undefined
}): BotTerminalLaunchResolution {
  if (!args.botSeedOptions?.model) {
    return { preferences: undefined, receipt: createWorkerLaunchReceipt({ agent: args.agent }) }
  }
  return resolveWorkerLaunchPreferences({
    ...args,
    surface: 'terminal',
    model: args.botSeedOptions.model,
    effort: args.botSeedOptions.effort,
    inheritedLaunchPreferences: 'bot'
  })
}

/** Defaults `--agent`, `--model`, `--effort`, and structured seed options from the originating bot when omitted. */
export function withBotWorkerLaunchDefaults<T extends BotDefaultableParams>(
  runtime: BotLaunchDefaultsRuntime,
  db: OrchestrationDb,
  caller: OrchestrationEntryCaller | undefined,
  helperCreator: DispatchContextRow | undefined,
  params: T,
  callerSpecifiedPreferences = params.model !== undefined || params.effort !== undefined
): T {
  if (params.terminal || !runtime.bots?.enabled()) {
    return params
  }
  const origin = resolveOriginBotSession(runtime, db, caller, helperCreator)
  if (!origin) {
    return params
  }
  const effective = resolveEffectiveBotSetup(runtime, origin.bot, origin.sessionId)
  const own = botLaunchSeedOptions(effective.launch)
  if (helperCreator) {
    const parentResult = inheritFromParentHelperDispatch(
      runtime,
      db,
      helperCreator.id,
      effective.agent,
      params,
      callerSpecifiedPreferences
    )
    if (parentResult) {
      return parentResult
    }
  }
  const agent = params.agent ?? effective.agent
  const withAgent = agent === params.agent ? params : { ...params, agent }
  if (
    resolveTargetAgent(runtime, params.on, agent) !== effective.agent ||
    callerSpecifiedPreferences ||
    params.inheritedLaunchPreferences ||
    params.botSeedOptions ||
    !own
  ) {
    return withAgent
  }
  const seed = botEffectiveLaunchOptions(readSettings(runtime), effective)
  const botSeedOptions = Object.keys(seed).length ? seed : undefined
  const carryRemote = Boolean(
    params.on &&
    own.model &&
    getAgentSessionOptionLaunchCatalog(effective.agent)?.supportsWorkerLaunchPreferences
  )
  return {
    ...params,
    agent,
    ...(carryRemote ? { model: own.model, inheritedLaunchPreferences: 'bot' as const } : {}),
    ...(carryRemote && own.effort ? { effort: own.effort } : {}),
    ...(botSeedOptions ? { botSeedOptions } : {})
  }
}

function inheritFromParentHelperDispatch<T extends BotDefaultableParams>(
  runtime: BotLaunchDefaultsRuntime,
  db: OrchestrationDb,
  helperDispatchId: string,
  botAgent: Bot['agent'],
  params: T,
  callerSpecifiedPreferences: boolean
): T | undefined {
  const parentRow = db.getWorkerDispatch(helperDispatchId)
  const parent = parentRow ? parseRecordedWorkerLaunchOptions(parentRow.start_options) : undefined
  if (!parent?.agent) {
    return undefined
  }
  const resolvedParent = resolveTargetAgent(runtime, params.on, parent.agent)
  const parentDiffers =
    resolvedParent !== botAgent || parent.model !== undefined || parent.effort !== undefined
  if (!parentDiffers) {
    return undefined
  }
  const agent = params.agent ?? parent.agent
  if (resolveTargetAgent(runtime, params.on, agent) !== resolvedParent) {
    return undefined
  }
  const withAgent = agent === params.agent ? params : { ...params, agent }
  if (
    callerSpecifiedPreferences ||
    params.inheritedLaunchPreferences ||
    (!parent.model && !parent.effort)
  ) {
    return withAgent
  }
  return {
    ...params,
    agent,
    ...(parent.model ? { model: parent.model } : {}),
    ...(parent.effort ? { effort: parent.effort } : {}),
    inheritedLaunchPreferences: 'bot'
  }
}

function findBotOfSession(bots: OrcaRuntimeService['bots'], sessionId: string): Bot | null {
  return (
    botOfSession(bots, sessionId) ??
    bots.list().find((entry) => botHomes(entry).some((home) => home.sessionId === sessionId)) ??
    null
  )
}

function resolveOriginBotSession(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  db: OrchestrationDb,
  caller: OrchestrationEntryCaller | undefined,
  helperCreator: DispatchContextRow | undefined
): { bot: Bot; sessionId: string | undefined } | undefined {
  if (!helperCreator) {
    const session = sessionCallerOf(caller)
    const bot =
      botOfHome(runtime.bots, session) ??
      (session?.sessionId
        ? (findBotOfSession(runtime.bots, session.sessionId) ?? undefined)
        : undefined)
    return bot ? { bot, sessionId: session?.sessionId ?? undefined } : undefined
  }
  let matchedBot: Bot | null = null
  const sessionId = findOriginSessionOfDispatch(db, helperCreator.id, (candidate) => {
    matchedBot = findBotOfSession(runtime.bots, candidate)
    return matchedBot !== null
  })
  return matchedBot && sessionId ? { bot: matchedBot, sessionId } : undefined
}

function resolveEffectiveBotSetup(
  runtime: BotLaunchDefaultsRuntime,
  bot: Bot,
  sessionId: string | undefined
): Pick<Bot, 'agent' | 'launch'> {
  if (!sessionId) {
    return bot
  }
  const host = getStructuredAgentSessionHost()
  const store = host?.deps?.store
  const baseSetup = findAutomationSessionSetup(runtime, host, bot, sessionId) ?? bot
  const liveId =
    store &&
    typeof store.getConversation === 'function' &&
    typeof store.listConversations === 'function'
      ? createCanonicalSessionResolver({
          getRecord: (id) => store.getConversation(id),
          listRecords: () => store.listConversations()
        })(sessionId)
      : sessionId
  const record = store?.getRecord?.(liveId) ?? store?.getRecord?.(sessionId) ?? null
  const liveAgent = botSessionAgent(baseSetup.agent, record?.provider)
  return liveAgent !== baseSetup.agent ? botOnSetup(baseSetup, { agent: liveAgent }) : baseSetup
}

function findAutomationSessionSetup(
  runtime: BotLaunchDefaultsRuntime,
  host: ReturnType<typeof getStructuredAgentSessionHost>,
  bot: Bot,
  sessionId: string
): Pick<Bot, 'agent' | 'launch'> | undefined {
  const store = host?.deps?.store
  const rootOf =
    host && store && typeof store.listConversations === 'function' ? botHomeRootOf(host) : null
  const root = (id: string) => (rootOf && isOrcaSessionId(id) ? rootOf(id) : id)
  const targetRoot = root(sessionId)
  if (
    botHomes(bot).some((home) => root(home.sessionId) === targetRoot) ||
    !runtime.listAutomationsForScope ||
    !runtime.listAutomationRunsByAutomation
  ) {
    return undefined
  }
  let automations: ReturnType<OrcaRuntimeService['listAutomationsForScope']>['automations']
  try {
    automations = runtime.listAutomationsForScope().automations
  } catch {
    return undefined
  }
  const own = automations.filter(
    (entry) => entry.bot?.botId === bot.id && entry.bot.runsIn === 'new' && entry.bot.agentSetup
  )
  if (!own.length) {
    return undefined
  }
  const runsByAutomation = runtime.listAutomationRunsByAutomation(own.map((entry) => entry.id))
  const matched = own.find((entry) =>
    (runsByAutomation.get(entry.id) ?? []).some((run) =>
      Boolean(run.chatSessionId && root(run.chatSessionId) === targetRoot)
    )
  )
  return matched ? botAutomationSetup(matched.bot!, bot) : undefined
}

function readSettings(runtime: BotLaunchDefaultsRuntime) {
  try {
    return runtime.requireStore?.().getSettings()
  } catch {
    return undefined
  }
}

function resolveTargetAgent(
  runtime: BotLaunchDefaultsRuntime,
  on: string | undefined,
  selector: string | undefined
): string | undefined {
  if (!selector || isTuiAgent(selector) || on) {
    return !selector || isTuiAgent(selector) ? selector : undefined
  }
  try {
    return runtime.resolveOrchestrationAgentLauncher?.(selector)
  } catch {
    return undefined
  }
}
