import type { CanUseTool, OnElicitation } from '@anthropic-ai/claude-agent-sdk'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'

/** The reason Orca gives a Claude permission request's abort when the agent ended. The SDK aborts
 *  every open request alike on end of output, as it aborts one Claude withdrew. */
export const CLAUDE_AGENT_ENDED_ABORT = new Error('the Claude agent ended')

/** Re-raises `signal`'s abort with the agent-ended reason when `ended` holds at that moment. */
export function claudeAgentEndedSignal(signal: AbortSignal, ended: () => boolean): AbortSignal {
  const marked = new AbortController()
  const abort = (): void => marked.abort(ended() ? CLAUDE_AGENT_ENDED_ABORT : signal.reason)
  if (signal.aborted) {
    abort()
  } else {
    signal.addEventListener('abort', abort, { once: true })
  }
  return marked.signal
}

function claudeChildEnded(managed: () => ManagedProviderProcess | null | undefined): () => boolean {
  return () => {
    const child = managed()
    return child?.child.stdout.readableEnded === true || child?.rootVerdict === 'exited'
  }
}

/** The SDK's `canUseTool` option: requests it aborts after the child's output ended carry the
 *  agent-ended reason. `managed` is the child once spawned. */
export function claudeAgentEndedCanUseTool(
  canUseTool: CanUseTool | undefined,
  managed: () => ManagedProviderProcess | null | undefined
): { canUseTool?: CanUseTool } {
  const ended = claudeChildEnded(managed)
  return canUseTool
    ? {
        canUseTool: (toolName, input, options) =>
          canUseTool(toolName, input, {
            ...options,
            signal: claudeAgentEndedSignal(options.signal, ended)
          })
      }
    : {}
}

/** The SDK's `onElicitation` option, whose aborts after the child's output ended say so. */
export function claudeAgentEndedOnElicitation(
  onElicitation: OnElicitation | undefined,
  managed: () => ManagedProviderProcess | null | undefined
): { onElicitation?: OnElicitation } {
  const ended = claudeChildEnded(managed)
  return onElicitation
    ? {
        onElicitation: (request, options) =>
          onElicitation(request, {
            ...options,
            signal: claudeAgentEndedSignal(options.signal, ended)
          })
      }
    : {}
}
