import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import type { AgentPtyOwnership } from './agent-pty-ownership'
import {
  observeAgentForegroundInPty,
  type RendererPtyForegroundVerdict
} from './agent-exited-shell-check'

const HOOK_SUBMIT_FOREGROUND_TIMEOUT_MS = 1000

/** Bounded fresh foreground observation for hook-added Enter; fails closed to 'unknown' on timeout. */
export async function observeAgentForegroundWithin(
  ptyId: string,
  ownership?: AgentPtyOwnership
): Promise<RendererPtyForegroundVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      observeAgentForegroundInPty(ptyId, ownership),
      new Promise<RendererPtyForegroundVerdict>((resolve) => {
        timer = globalThis.setTimeout(() => resolve('unknown'), HOOK_SUBMIT_FOREGROUND_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer)
    }
  }
}

/** Re-verifies positive foreground proof and caller preconditions right before sending hook-added Enter. */
export async function canSendHookAddedEnter(
  ptyId: string,
  beforePaste?: () => boolean | Promise<boolean>,
  ownership?: AgentPtyOwnership
): Promise<boolean> {
  return (
    (await observeAgentForegroundWithin(ptyId, ownership)) === 'non-shell' &&
    (await beforePaste?.()) !== false
  )
}

/** Evaluates `terminal.send` once on a logical launch draft before framing/chunking and Enter. */
export async function evaluateLaunchDraftBeforePaste(args: {
  ptyId: string
  content: string
  inputKind: TerminalInputKind
  submit: boolean
  beforePaste?: () => boolean | Promise<boolean>
  ownership?: AgentPtyOwnership
}): Promise<
  | { allowed: true; text: string; submit: boolean; confirmSubmit?: () => Promise<boolean> }
  | { allowed: false }
> {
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
  if (verdict.enter && !args.submit) {
    const foreground = await observeAgentForegroundWithin(args.ptyId, args.ownership)
    if (foreground === 'shell' || (await args.beforePaste?.()) === false) {
      return { allowed: false }
    }
    if (foreground !== 'non-shell') {
      // Unproven foreground (remote, Windows, SSH, timeout, error): withhold hook-added Enter, keep the draft paste.
      return verdict.text.length > 0
        ? { allowed: true, text: verdict.text, submit: false }
        : { allowed: false }
    }
    const confirmSubmit = (): Promise<boolean> =>
      canSendHookAddedEnter(args.ptyId, args.beforePaste, args.ownership)
    return { allowed: true, text: verdict.text, submit: true, confirmSubmit }
  }
  return { allowed: true, text: verdict.text, submit: verdict.enter }
}
