import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import { shellReplacedAgentInPty } from './agent-exited-shell-check'

const EXITED_AGENT_CHECK_TIMEOUT_MS = 1000

async function shellReplacedWithin(ptyId: string): Promise<boolean> {
  let timer: number | undefined
  try {
    return await Promise.race([
      shellReplacedAgentInPty(ptyId),
      new Promise<boolean>((resolve) => {
        timer = window.setTimeout(() => resolve(false), EXITED_AGENT_CHECK_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer)
    }
  }
}

/** Evaluates `terminal.send` once on a logical launch draft before framing/chunking and Enter. */
export async function evaluateLaunchDraftBeforePaste(args: {
  ptyId: string
  content: string
  inputKind: TerminalInputKind
  submit: boolean
  beforePaste?: () => boolean | Promise<boolean>
}): Promise<{ allowed: true; text: string; submit: boolean } | { allowed: false }> {
  if (args.inputKind !== 'launch' || !window.api?.pty?.evaluateDraftHook) {
    return { allowed: true, text: args.content, submit: args.submit }
  }
  const verdict = await window.api.pty.evaluateDraftHook(
    args.ptyId,
    args.content,
    args.inputKind,
    args.submit
  )
  if (!verdict.allowed || (await args.beforePaste?.()) === false) {
    return { allowed: false }
  }
  if (verdict.enter && !args.submit && (await shellReplacedWithin(args.ptyId))) {
    // A plugin-added Enter skips the earlier readiness check; never submit into a shell that replaced the agent.
    return { allowed: false }
  }
  return { allowed: true, text: verdict.text, submit: verdict.enter }
}
