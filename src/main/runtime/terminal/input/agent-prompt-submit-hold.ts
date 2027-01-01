import {
  projectedComposerDraft,
  projectedPromptRow,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '#shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isAntigravityComposerRule } from '#shared/terminal/input/antigravity-composer'
import type { RuntimeTerminalPromptSubmitHold } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'

type SubmitHoldScreen = Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>

/** The pasted text and any `leadLine` typed ahead of it; a Windows brief pointer has none. */
export type PastedAgentPrompt = {
  prompt: string | undefined
  leadLine: string | undefined
  workerBrief: true | undefined
}

function isPastedPromptDraft(
  draft: string | undefined,
  { prompt, leadLine }: PastedAgentPrompt
): boolean {
  if (!draft || prompt === undefined) {
    return false
  }
  if (isHeldAgentPromptDraft(draft, prompt, 0)) {
    return true
  }
  if (!leadLine) {
    return false
  }
  // Claude wraps the lead line and may collapse the paste after it into a chip.
  const unwrapped = draft.replace(/\s+/g, ' ')
  return (
    isHeldAgentPromptDraft(draft, `${leadLine} ${prompt}`, 0) ||
    (unwrapped.startsWith(`${leadLine} `) &&
      isHeldAgentPromptDraft(unwrapped.slice(leadLine.length), prompt, 0))
  )
}

type ComposerBorder = (row: string | undefined) => boolean

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
// Vibe right-aligns its model and mode in the top rule, and a vim mode or one key hint sits in the bottom one.
const VIBE_COMPOSER_TOP_RE = new RegExp(String.raw`^\u2500+ .*\u2500$`)
const VIBE_COMPOSER_BOTTOM_RE = new RegExp(
  String.raw`^\u2500(?: INSERT )?\u2500{8,}(?: Ctrl\+(?:X navigate|S restore stash) \u2500)?$`
)

/** The agents whose `>` composer the projection does not read, and the rules each draws around it. */
const RULED_COMPOSER_BORDERS: Partial<
  Record<TerminalAgent, { top: ComposerBorder; bottom: ComposerBorder }>
> = {
  antigravity: { top: isAntigravityComposerRule, bottom: isAntigravityComposerRule },
  'mistral-vibe': {
    top: (row) => VIBE_COMPOSER_TOP_RE.test(row?.trim() ?? ''),
    bottom: (row) => VIBE_COMPOSER_BOTTOM_RE.test(row?.trim() ?? '')
  }
}

/** The rows below the paste held in the agent's ruled `>` composer. */
function rowsBelowRuledPrompt(
  agent: TerminalAgent | null,
  lines: readonly string[],
  pasted: PastedAgentPrompt
): readonly string[] | null {
  const borders = agent && RULED_COMPOSER_BORDERS[agent]
  if (!borders) {
    return null
  }
  const top = lines.findLastIndex(
    (line, index) => /^\s*>\s/.test(line) && borders.top(lines[index - 1])
  )
  const height = top === -1 ? -1 : lines.slice(top).findIndex(borders.bottom)
  if (height === -1) {
    return null
  }
  const rows = lines.slice(top, top + height).map((line) => line.trim())
  return isPastedPromptDraft(rows.join('\n').slice(1).trim(), pasted)
    ? lines.slice(top + height)
    : null
}

/** What Enter would answer instead of submitting the paste: a dialog on the screen, or a permission
 *  signal. A settled signal holds until a caught-up screen shows exactly the worker brief in the
 *  composer, since an idle title can cover a menu that is still open (#79369). */
export function readPastedPromptSubmitHold(
  agent: TerminalAgent | null,
  screen: SubmitHoldScreen | null,
  pasted: PastedAgentPrompt,
  permission: 'none' | 'settled' | 'live',
  screenCaughtUp: boolean
): RuntimeTerminalPromptSubmitHold | null {
  const draft = screen ? projectedComposerDraft(screen) : undefined
  const projectedHoldsPrompt = isPastedPromptDraft(draft, pasted)
  const belowRuledPrompt =
    screen && !projectedHoldsPrompt ? rowsBelowRuledPrompt(agent, screen.lines, pasted) : null
  if (screen) {
    // A dialog takes the composer's place, so nothing above or in the held prompt is one (#56830).
    // Any other draft goes back: it may be a dialog's selected row.
    const lines = projectedHoldsPrompt
      ? screen.lines.slice(projectedPromptRow(screen.lines) + 1)
      : (belowRuledPrompt ?? restoreProjectedComposerDraft(screen.lines, draft))
    const dialog = detectTerminalWaitBlockedReason(lines.join('\n'))
    if (dialog) {
      return dialog
    }
  }
  const briefShown =
    pasted.workerBrief && (projectedHoldsPrompt || belowRuledPrompt !== null) && screenCaughtUp
  return permission === 'none' || (permission === 'settled' && briefShown)
    ? null
    : 'agent-approval-prompt'
}
