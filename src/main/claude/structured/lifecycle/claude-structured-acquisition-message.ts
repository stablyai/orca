import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeStatusLineWindow } from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeStructuredSessionAdapterDeps } from '../claude-structured-session-state'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  claudeForeignFrameRefusesStartup,
  type createClaudeInitProof,
  readClaudeFrameString,
  readClaudeInit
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

export function acceptsClaudeAcquisitionMessage(
  message: Record<string, unknown>,
  launch: ClaudeStructuredLaunch | null,
  initProof: ReturnType<typeof createClaudeInitProof>
): boolean {
  if (readClaudeFrameString(message, 'session_id') === launch?.providerSessionId) {
    return true
  }
  if (launch && claudeForeignFrameRefusesStartup(message, launch)) {
    initProof.refuse()
  }
  return false
}

/** A reattached kept agent's cached init proves the session exactly as a live one would: the same
 *  acceptance policy, so a foreign kept agent's init refuses the proof instead of settling it. */
export function settlesClaudeKeptInitProof(
  message: Record<string, unknown>,
  launch: ClaudeStructuredLaunch | null,
  initProof: ReturnType<typeof createClaudeInitProof>
): ReturnType<typeof readClaudeInit> {
  if (!acceptsClaudeAcquisitionMessage(message, launch, initProof)) {
    return null
  }
  return readClaudeInit(message)
}

/** The kept-init handler for a reattach: the daemon's cached init settles the proof before any
 *  replayed output, so a request the agent already asked waits on a proof it can still earn. */
export function onClaudeKeptInit(deps: {
  attempt: { cancelled: boolean }
  launched: ClaudeStructuredLaunch | null
  initProof: ReturnType<typeof createClaudeInitProof>
}): NonNullable<ClaudeStreamJsonConnectionHandlers['onKeptInit']> {
  return (message) => {
    if (deps.attempt.cancelled) {
      return
    }
    const init = settlesClaudeKeptInitProof(message, deps.launched, deps.initProof)
    if (init) {
      deps.initProof.resolve(init)
    }
  }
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
