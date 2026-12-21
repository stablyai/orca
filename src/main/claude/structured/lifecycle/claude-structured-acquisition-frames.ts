import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeStatusLineWindow } from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from './claude-structured-acquisition-message'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeStructuredSessionAdapterDeps } from '../claude-structured-session-state'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  claudeForeignFrameRefusesStartup,
  type createClaudeInitProof,
  readClaudeFrameString
} from '../startup/claude-structured-init-proof'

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
      if (
        message.type === 'assistant' &&
        message.api_error === 'usage_limit_reached' &&
        isRootClaudeFrame(message)
      ) {
        const info = claudeRecord(claudeRecord(message.api_error_params)?.rate_limit_info)
        if (
          info?.rateLimitType !== 'seven_day_overage_included' ||
          info.status !== 'rejected' ||
          info.overageStatus === 'allowed' ||
          info.overageStatus === 'allowed_warning' ||
          info.isUsingOverage === true ||
          info.overageInUse === true ||
          typeof info.resetsAt !== 'number'
        ) {
          return
        }
        const now = Date.now()
        const reset = usageLimitResetsAt(info.resetsAt * 1000, now)
        if (reset && reset > now) {
          report({
            configDir: recipe.home,
            fiveHour: null,
            sevenDay: null,
            fableLimitResetAt: reset
          })
        }
      }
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
