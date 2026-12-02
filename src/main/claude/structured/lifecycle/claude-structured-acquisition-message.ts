import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  readClaudeRateLimitEventWindows
} from '../journal/claude-usage-limits'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeStructuredSessionAdapterDeps } from '../claude-structured-session-state'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  claudeForeignFrameRefusesStartup,
  type createClaudeInitProof,
  readClaudeFrameString
} from '../startup/claude-structured-init-proof'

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
  if (!recipe) {
    return launch
  }
  const report = bind(recipe.home, recipe.route === 'managed' ? recipe.accountId : null)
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
