import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeStatusLineWindow } from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from './claude-structured-acquisition-message'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { trackClaudeSystemDefaultChat } from '../../../claude-accounts/runtime-auth/claude-saved-login-use'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import { claudeReportedEnvCredential, claudeRoutesElsewhere } from '../startup/claude-external-auth'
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
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => isNonSubscriptionEnvInUse(name, launch.env?.[name]))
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

/** Only Claude knows of a token its launcher sets, and it names what it signed in with. */
export function reportClaudeSystemDefaultSignIn(
  input: StructuredAgentSessionAcquireInput,
  { connection, initialization }: Pick<ClaudeSession, 'connection' | 'initialization'>
): void {
  const recipe = initialization.accountRecipe
  const systemHome = getClaudeProfileRouter()?.systemDefaultHome()
  if (
    input.launch?.location.executionHostId !== 'local' ||
    input.launch.location.wslDistro !== null ||
    recipe?.route !== 'system' ||
    !systemHome ||
    // Another configuration directory holds another login.
    normalizeRuntimePathForLocalPlatform(recipe.home, process.platform) !==
      normalizeRuntimePathForLocalPlatform(systemHome, process.platform) ||
    // This launch's account need not be a kept agent's account.
    keptClaudeAgentRelay(connection)
  ) {
    return
  }
  void connection.initializationResult().then(
    (result) => {
      const credential = claudeReportedEnvCredential(result, null)
      const account = claudeRecord(claudeRecord(result)?.account)
      // A chat on an API key or another provider says nothing about the saved login.
      if (
        (credential === null || credential === 'CLAUDE_CODE_OAUTH_TOKEN') &&
        // Claude names no key source until the helper has run.
        account?.tokenSource !== 'apiKeyHelper' &&
        account?.apiKeySource !== 'apiKeyHelper' &&
        !claudeRoutesElsewhere({ initialization: result })
      ) {
        trackClaudeSystemDefaultChat(credential !== null, connection.exited)
      }
    },
    () => {}
  )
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
