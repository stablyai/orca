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
  createClaudeInitProof,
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

export function reportClaudeAcquisitionUsage(
  input: StructuredAgentSessionAcquireInput,
  report: ClaudeStructuredSessionAdapterDeps['onAccountRateLimits'],
  launch: ClaudeStructuredLaunch | null,
  message: Record<string, unknown>
): void {
  if (
    message.type !== 'rate_limit_event' ||
    !report ||
    !launch ||
    input.launch?.location.executionHostId !== 'local' ||
    input.launch.location.wslDistro !== null ||
    launch.configuredProgram ||
    !isRootClaudeFrame(message) ||
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launch.env?.[name]?.trim())
  ) {
    return
  }
  const windows = readClaudeRateLimitEventWindows(message)
  if (windows) {
    report({
      ...windows,
      configDir:
        launch.accountRecipe?.route === 'managed'
          ? launch.accountRecipe.home
          : (launch.env?.CLAUDE_CONFIG_DIR ?? null),
      paneKey: input.identity.sessionId,
      sessionId: launch.providerSessionId
    })
  }
}
