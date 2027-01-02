import type { ReadAgentInputLine } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import {
  buildAgentTuiClearInputForText,
  isPartOfAgentTuiSeed,
  isTooTallForAgentTuiClear
} from '#shared/agent-launch/startup/agent-tui-input-clear'

type NativeChatLaunchDraftSendPlan =
  /** Input line holds a stale injected draft — replace it, clearing every line. */
  | { kind: 'replace-draft'; clearInput: string; seededText: string }
  /** No injected draft is parked on the line; keep the ordinary send path. */
  | { kind: 'default' }

/** Visual wrapping loses logical lines, so replace from the composer copy rather than trusting a screen match. */
function planNativeChatLaunchDraftSend(args: {
  /** Text Orca injected into the TUI line, or null when nothing is parked there. */
  seededText: string | null | undefined
}): NativeChatLaunchDraftSendPlan {
  const seededText = args.seededText
  if (!seededText || seededText.trim() === '') {
    return { kind: 'default' }
  }
  return {
    kind: 'replace-draft',
    clearInput: buildAgentTuiClearInputForText(seededText),
    seededText
  }
}

type NativeChatInputLineSendOptions = {
  clearInput: string | null
  readInputLine: ReadAgentInputLine
}

/** Size the clear to what the agent's input line holds. */
export function resolveNativeChatInputLineSend(
  readInputLine: ReadAgentInputLine
): NativeChatInputLineSendOptions {
  const draft = readInputLine()
  if (isTooTallForAgentTuiClear(draft ?? readInputLine({ scrolledPart: true }))) {
    return { clearInput: null, readInputLine }
  }
  return { clearInput: buildAgentTuiClearInputForText(draft), readInputLine }
}

/** Replace a parked launch draft, otherwise clear whatever the input line holds. */
export function resolveNativeChatLaunchDraftSend(args: {
  launchDraft: { agent: string; text: string } | null | undefined
  launchDraftResolved: boolean
  agent: string
  readInputLine: ReadAgentInputLine
}): { plan: NativeChatLaunchDraftSendPlan; sendOptions: NativeChatInputLineSendOptions } {
  const { launchDraft, launchDraftResolved, agent, readInputLine } = args
  // A resolved prefill no longer owns TUI input; clearing again could erase the user’s replacement.
  const seededText =
    launchDraft && launchDraft.agent === agent && !launchDraftResolved ? launchDraft.text : null
  const plan = planNativeChatLaunchDraftSend({ seededText })
  if (plan.kind !== 'replace-draft') {
    return { plan, sendOptions: resolveNativeChatInputLineSend(readInputLine) }
  }
  const draft = readInputLine()
  const scrolledPart = draft == null ? readInputLine({ scrolledPart: true }) : null
  // A scrolled box counts wrapped rows, so the seed tells how many lines to clear until it is edited.
  const edited = scrolledPart != null && !isPartOfAgentTuiSeed(scrolledPart, plan.seededText)
  const tooTall =
    isTooTallForAgentTuiClear(plan.seededText) ||
    isTooTallForAgentTuiClear(edited ? scrolledPart : draft)
  return { plan, sendOptions: { clearInput: tooTall ? null : plan.clearInput, readInputLine } }
}
