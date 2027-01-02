import { classifyErrorCode } from '../helper-process/agent-browser-command-errors'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  parseAgentBrowserJsonOutput,
  UnreadableAgentBrowserReply,
  type AgentBrowserRunOptions,
  type OnBrowserLaunch,
  type AgentBrowserEnvelope
} from './agent-browser-batch-command'

export function translateResult(
  stdout: string,
  options?: AgentBrowserRunOptions,
  onLaunch?: OnBrowserLaunch
): { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } } {
  let parsed: AgentBrowserEnvelope
  try {
    parsed = parseAgentBrowserJsonOutput(stdout, options, onLaunch)
  } catch {
    throw new UnreadableAgentBrowserReply(
      `Unexpected output from agent-browser: ${sliceAtCodeUnitLimit(stdout, 1000)}`
    )
  }
  if (parsed.success) {
    return { ok: true, result: parsed.data }
  }
  const message = parsed.error ?? 'Unknown browser error'
  return {
    ok: false,
    error: {
      code: classifyErrorCode(message),
      message
    }
  }
}
