import { classifyErrorCode } from '../helper-process/agent-browser-command-errors'
import {
  parseAgentBrowserJsonOutput,
  type AgentBrowserEnvelope
} from './agent-browser-batch-command'
import { maskPasswordValueLengths } from './agent-browser-password-mask'
import {
  scrubBrowserPasswordReply,
  scrubBrowserPasswordText
} from '../../../browser-passwords/browser-password-agent-reply-scrub'

export function translateResult(
  stdout: string,
  options?: { cliArgv?: boolean }
): { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } } {
  let parsed: AgentBrowserEnvelope
  try {
    parsed = parseAgentBrowserJsonOutput(stdout, options)
  } catch {
    return {
      ok: false,
      error: {
        code: 'browser_error',
        message: `Unexpected output from agent-browser: ${scrubBrowserPasswordText(stdout).slice(0, 1000)}`
      }
    }
  }
  if (parsed.success) {
    // Why here: every agent-browser reply Orca hands an agent passes this one point. A password
    // `orca browser login` filled is replaced wherever the page or agent made it visible.
    return { ok: true, result: scrubBrowserPasswordReply(maskPasswordValueLengths(parsed.data)) }
  }
  const message = scrubBrowserPasswordText(parsed.error ?? 'Unknown browser error')
  return {
    ok: false,
    error: {
      code: classifyErrorCode(message),
      message
    }
  }
}
