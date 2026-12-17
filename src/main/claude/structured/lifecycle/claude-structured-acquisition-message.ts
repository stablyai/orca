import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeStatusLineWindow } from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { isRootClaudeFrame, isStrictRootClaudeFrame } from '../turns/claude-turn-opening'
import { adoptClaudeSuccessor } from '../turns/claude-structured-resume-point'
import {
  claudeForeignFrameRefusesStartup,
  type createClaudeInitProof,
  readClaudeFrameString
} from '../startup/claude-structured-init-proof'

/** Billing that bypasses Claude's account subscription windows. */
export const CLAUDE_NON_SUBSCRIPTION_ENV = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
] as const

/** The stream uses fractional utilization, unlike the status line's percentage. */
function readClaudeRateLimitEventWindows(message: Record<string, unknown>): {
  fiveHour: ClaudeStatusLineWindow | null
  sevenDay: ClaudeStatusLineWindow | null
} | null {
  const info = claudeRecord(message.rate_limit_info)
  if (!info) {
    return null
  }
  const unified = claudeRecord(info.unifiedWindows)
  const window = (name: 'five_hour' | 'seven_day'): ClaudeStatusLineWindow | null => {
    const raw = claudeRecord(unified?.[name])
    const candidate =
      typeof raw?.utilization === 'number' && Number.isFinite(raw.utilization)
        ? raw
        : info.rateLimitType === name
          ? info
          : null
    const utilization = candidate?.utilization
    if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0) {
      return null
    }
    const resetsAt = candidate?.resetsAt
    return {
      used_percentage: Math.round(utilization * 10_000) / 100,
      ...(typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0
        ? { resets_at: resetsAt }
        : {})
    }
  }
  const fiveHour = window('five_hour')
  const sevenDay = window('seven_day')
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null
}

/** Admits a frame under the session's current id. Only the published, current session follows an
 *  in-CLI reset; 'adopted' marks the successor's init. */
export function admitClaudeAcquisitionMessage(
  delivery: {
    sessionId: string
    sessions: ReadonlyMap<string, ClaudeSession>
    initProof: ReturnType<typeof createClaudeInitProof>
    callbacks: { trackBackgroundWrite?: (write: Promise<void>) => void }
  },
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistProviderFork'>,
  launch: ClaudeStructuredLaunch | null,
  live: ClaudeSession | null,
  message: Record<string, unknown>
): 'rejected' | 'accepted' | 'adopted' {
  const { sessionId } = delivery
  const successor =
    live && delivery.sessions.get(sessionId) === live ? claudeResetSuccessor(live, message) : null
  if (live && successor) {
    adoptClaudeSuccessor(sessionId, live, successor, deps, delivery.callbacks.trackBackgroundWrite)
  }
  const current = live?.providerSessionId ?? launch?.providerSessionId
  if (readClaudeFrameString(message, 'session_id') === current) {
    return successor ? 'adopted' : 'accepted'
  }
  if (launch && claudeForeignFrameRefusesStartup(message, launch)) {
    delivery.initProof.refuse()
  }
  return 'rejected'
}

/** A root reset under the current id arms; the next root init names the successor, and a root
 *  result under the current id disarms. A SessionStart hook frame is not an init. */
function claudeResetSuccessor(
  session: Pick<ClaudeSession, 'providerSessionId' | 'resetPending'>,
  message: Record<string, unknown>
): string | null {
  if (!isStrictRootClaudeFrame(message)) {
    return null
  }
  const id = readClaudeFrameString(message, 'session_id')
  if (message.type === 'conversation_reset') {
    session.resetPending = id === session.providerSessionId
    return null
  }
  if (!session.resetPending) {
    return null
  }
  if (message.type === 'system' && message.subtype === 'init') {
    session.resetPending = false
    return id !== null && id !== session.providerSessionId ? id : null
  }
  if (message.type === 'result' && id === session.providerSessionId) {
    session.resetPending = false
  }
  return null
}

export function withClaudeAcquisitionUsage<T extends ClaudeStructuredLaunch>(
  input: StructuredAgentSessionAcquireInput,
  bind: ClaudeStructuredSessionAdapterDeps['bindAccountRateLimits'],
  launch: T
): T & { reportUsage?: (message: Record<string, unknown>) => void } {
  if (
    !bind ||
    input.launch?.location.executionHostId !== 'local' ||
    input.launch.location.wslDistro !== null ||
    launch.configuredProgram ||
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launch.env?.[name]?.trim())
  ) {
    return launch
  }
  const recipe = launch.accountRecipe
  if (recipe?.route !== 'managed') {
    return launch
  }
  const report = bind(recipe.home, recipe.accountId)
  if (!report) {
    return launch
  }
  return {
    ...launch,
    reportUsage(message) {
      if (message.type === 'rate_limit_event' && isRootClaudeFrame(message)) {
        const windows = readClaudeRateLimitEventWindows(message)
        if (windows) {
          report({
            ...windows,
            configDir: recipe.home,
            paneKey: input.identity.sessionId,
            sessionId: launch.providerSessionId
          })
        }
      }
    }
  }
}

export function withoutKeptClaudeUsage<
  T extends Pick<ClaudeStreamJsonConnectionHandlers, 'onReattach'>
>(handlers: T, launch: ReturnType<typeof withClaudeAcquisitionUsage> | null): T {
  return {
    ...handlers,
    onReattach() {
      // Replay has no proof that the kept process used this launch's credentials.
      delete launch?.reportUsage
      return handlers.onReattach?.()
    }
  }
}
