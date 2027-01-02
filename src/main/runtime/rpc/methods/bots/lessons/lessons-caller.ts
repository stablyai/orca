import type { Bot } from '#shared/bot-types'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { BOT_TOKEN_ENDED, botOfToken } from '../../../../../bots/access/bot-of-caller'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { BotSharedLessonError } from '../../../../../bots/lessons/bot-shared-lesson-error'
import type { BotSharedLessons } from '../../../../../bots/lessons/bot-shared-lesson-store'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botToolRelay, type BotToolRelay } from '../../../../../bots/tool-relay/bot-tool-relay'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'

type BotLessonsCallerParams = {
  botToken?: string
  callerSessionId?: string
}

type BotLessonsRpcRuntime = {
  parts: {
    bots: {
      records: {
        enabled: () => boolean
        assertEnabled: () => void
        list: () => Bot[]
      }
      lookAround: {
        botOfLook: (sessionId: string) => string | null
        botOfTidyUp: (sessionId: string) => string | null
      }
      botLessons: BotSharedLessons
    }
    records: {
      getTerminalHandleForPaneKey: (paneKey: string) => string | null
      teammateOfTerminalHandle: (handle: string) => unknown
    }
    orchestration: {
      getOrchestrationDb: () => {
        dispatchLookup: {
          getActiveDispatchForTerminal: (handle: string, paneKey?: string) => unknown
        }
      }
    }
    agents: {
      isTerminalRunningAgent: (handle: string) => Promise<boolean>
    }
  }
}

export type BotLessonsRpcContext = {
  runtime: BotLessonsRpcRuntime
  caller?: RpcCallerIdentity
  pairedDeviceId?: string
  callerScope?: RpcCallerScope
  plugin?: { key: string; name: string }
  orchestrationCaller?: OrchestrationEntryCaller
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  /** Optional overrides for isolated unit tests. */
  botTokenRelay?: Pick<BotToolRelay, 'botOf'>
  botOfSessionId?: (sessionId: string) => Bot | null
}

type LessonsCaller = { kind: 'owner' } | { kind: 'bot'; bot: Bot }

const OWNER_ONLY_REFUSAL = 'Only the owner can approve, decline, edit, or withdraw shared lessons.'
const FORBIDDEN_CALLER_REFUSAL = 'This caller is not permitted to access shared lessons.'

function assertLocalNonSharedTransport(context: BotLessonsRpcContext): void {
  if (
    !context.caller ||
    context.plugin !== undefined ||
    context.pairedDeviceId !== undefined ||
    context.caller.kind === 'paired-device' ||
    (context.callerScope !== undefined && context.callerScope.kind !== 'owner') ||
    botShareScopeOf(context) !== null
  ) {
    throw new BotSharedLessonError('forbidden', FORBIDDEN_CALLER_REFUSAL)
  }
}

function resolveSessionBot(
  context: BotLessonsRpcContext,
  sessionId: string,
  allowLookAround: boolean
): Bot | null {
  const { runtime } = context
  if (runtime.parts.bots.lookAround.botOfTidyUp(sessionId) !== null) {
    throw new BotSharedLessonError('forbidden', 'Tidy-up runs cannot access shared lessons.')
  }
  // Check look-around before botOfSession because look-around runs in the bot's home workspace.
  const lookBotId = runtime.parts.bots.lookAround.botOfLook(sessionId)
  if (lookBotId) {
    if (!allowLookAround) {
      throw new BotSharedLessonError(
        'forbidden',
        'Look around runs are read-only and cannot propose shared lessons.'
      )
    }
    return runtime.parts.bots.records.list().find((entry) => entry.id === lookBotId) ?? null
  }
  return context.botOfSessionId
    ? context.botOfSessionId(sessionId)
    : botOfSession(runtime.parts.bots.records, sessionId)
}

async function isCleanLocalOwnerTerminal(context: BotLessonsRpcContext): Promise<boolean> {
  if (context.caller?.kind !== 'local-cli') {
    return false
  }
  const evidence = context.orchestrationCompatibilityEvidence ?? {}
  if (evidence.host || evidence.launchToken || evidence.agentSessionId) {
    return false
  }
  const { terminalHandle = '', paneKey } = evidence
  if (!terminalHandle && !paneKey) {
    return true
  }
  const { records, orchestration, agents } = context.runtime.parts
  const handle = (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
  if (!handle) {
    return false
  }
  return (
    !records.teammateOfTerminalHandle(handle) &&
    !orchestration
      .getOrchestrationDb()
      .dispatchLookup.getActiveDispatchForTerminal(handle, paneKey) &&
    !(await agents.isTerminalRunningAgent(handle))
  )
}

/** Fail-closed caller resolution: distinguishes authenticated bot callers from owner callers. */
export async function resolveLessonsCaller(
  context: BotLessonsRpcContext,
  params: BotLessonsCallerParams,
  options: { allowBot: boolean; allowLookAround?: boolean }
): Promise<LessonsCaller> {
  assertLocalNonSharedTransport(context)
  context.runtime.parts.bots.records.assertEnabled()

  const tokenResult = botOfToken(
    context.runtime,
    params.botToken,
    context.pairedDeviceId,
    context.botTokenRelay ?? botToolRelay
  )
  if (tokenResult.kind === 'ended') {
    throw new BotSharedLessonError('forbidden', BOT_TOKEN_ENDED)
  }
  const tokenBot = tokenResult.kind === 'bot' ? tokenResult.bot : null

  const verifiedSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const claimedSessionId =
    verifiedSessionId ??
    context.orchestrationCompatibilityEvidence?.agentSessionId ??
    params.callerSessionId
  const sessionBot = verifiedSessionId
    ? resolveSessionBot(context, verifiedSessionId, options.allowLookAround === true)
    : null

  if (tokenBot && sessionBot && tokenBot.id !== sessionBot.id) {
    throw new BotSharedLessonError(
      'forbidden',
      'Caller token and session belong to different bots.'
    )
  }

  const bot = tokenBot ?? sessionBot
  if (bot) {
    if (!options.allowBot) {
      throw new BotSharedLessonError('forbidden', OWNER_ONLY_REFUSAL)
    }
    return { kind: 'bot', bot }
  }

  if (claimedSessionId || context.orchestrationCaller !== undefined) {
    throw new BotSharedLessonError(
      'forbidden',
      options.allowBot ? FORBIDDEN_CALLER_REFUSAL : OWNER_ONLY_REFUSAL
    )
  }

  if (context.caller?.kind === 'desktop') {
    return { kind: 'owner' }
  }

  if (await isCleanLocalOwnerTerminal(context)) {
    return { kind: 'owner' }
  }

  throw new BotSharedLessonError(
    'forbidden',
    options.allowBot ? FORBIDDEN_CALLER_REFUSAL : OWNER_ONLY_REFUSAL
  )
}

export async function requireOwnerLessonsCaller(
  context: BotLessonsRpcContext,
  params: BotLessonsCallerParams
): Promise<void> {
  await resolveLessonsCaller(context, params, { allowBot: false })
}
