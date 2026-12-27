import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalPromptSubmitHold
} from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type {
  AgentPromptAftermath,
  AgentStatusReport
} from '../../../terminal/input/agent-prompt-aftermath'

/** How a start's brief went in: when the agent was ready, and the receipt of its write. */
export type UnconfirmedStartDelivery = {
  readyAt: number
  prompt: RuntimeTerminalPromptDelivery | undefined
}

const RENDER_WAIT_WORDS: Record<NonNullable<RuntimeTerminalPromptSubmit['renderWait']>, string> = {
  quiet: 'once its screen went quiet',
  draft: 'once the brief showed in its prompt',
  cap: "at the wait's limit, while its screen kept changing"
}

const REPORT_WORDS: Record<AgentStatusReport['status'], string> = {
  working: 'working',
  permission: 'waiting for a person',
  idle: 'at rest'
}

/** What a start-unconfirmed alert says of how the brief went in; a withheld Enter changes its advice. */
export type UnconfirmedStartEvidence = {
  lines: string[]
  /** Orca left the brief unsent because a dialog was on screen; Enter would answer the dialog. */
  withheld?: true
  /** A restart cut the start before Orca recorded handing the brief over. */
  cutBeforeBrief?: true
  /** It was the continue prompt a restart resume typed, not the start's brief. */
  continuePrompt?: true
  /** It was a typed notice of new mail to a worker already on its task. */
  mailNotice?: true
}

/** A resumed worker's continue prompt Orca left unsent, as its alert says it. */
export function describeWithheldContinue(
  hold: RuntimeTerminalPromptSubmitHold
): UnconfirmedStartEvidence {
  return {
    lines: [`Orca held the Enter: ${describeHold(hold)}.`],
    withheld: true,
    continuePrompt: true
  }
}

/** The stage of a start whose Enter Orca withheld, so a restart's report still knows it. */
export const SUBMIT_WITHHELD_STAGE = 'submit_withheld'

/** A withheld start reported after a restart: its delivery record is gone, its stage is not. */
export const WITHHELD_AFTER_RESTART_EVIDENCE: UnconfirmedStartEvidence = {
  lines: [
    'Orca typed the brief but did not press Enter: a dialog showed on its screen, or someone typed into its terminal.'
  ],
  withheld: true
}

/** Stages a start holds from its agent's terminal or chat opening until its brief is handed over. Only a
 *  restart leaves a start unknown here, and its agent would idle without the task. */
export const RESTART_CUT_BEFORE_BRIEF_STAGES: ReadonlySet<string> = new Set([
  'worktree_creating',
  'worktree_created',
  'terminal_readying',
  'setup_settled',
  'authority_attached'
])

/** The brief may still have arrived: a launch can carry it, and older binaries typed it unrecorded. */
export const CUT_BEFORE_BRIEF_EVIDENCE: UnconfirmedStartEvidence = {
  lines: [],
  cutBeforeBrief: true
}

/** What tells a lost Enter, a dialog that took it, and a turn Orca missed apart. */
export function describeUnconfirmedStartEvidence(
  delivery: UnconfirmedStartDelivery,
  aftermath: AgentPromptAftermath | null
): UnconfirmedStartEvidence | undefined {
  const submit = delivery.prompt?.submit
  if (!submit) {
    return undefined
  }
  const typed = `Orca typed the brief ${seconds(submit.pastedAt - delivery.readyAt)} after the agent was ready`
  if ('withheldFor' in submit) {
    if (aftermath?.processReplaced) {
      // The dialog was the old process's; the new one's screen decides what Enter does now.
      return {
        lines: [
          `${typed}, but did not press Enter: ${describeHold(submit.withheldFor)}.`,
          describeAftermath(aftermath, submit.pastedAt)
        ]
      }
    }
    return {
      lines: [`${typed}, but did not press Enter: ${describeHold(submit.withheldFor)}.`],
      withheld: true
    }
  }
  const wait = submit.renderWait ? ` ${RENDER_WAIT_WORDS[submit.renderWait]}` : ''
  return {
    lines: [
      `${typed} and pressed Enter ${seconds(submit.enteredAt - submit.pastedAt)} later${wait}.`,
      ...(aftermath ? [describeAftermath(aftermath, submit.enteredAt)] : [])
    ]
  }
}

function describeAftermath(aftermath: AgentPromptAftermath, enteredAt: number): string {
  if (aftermath.processReplaced) {
    return 'Its terminal now runs a different process than the one the brief went to.'
  }
  const seen = aftermath.turnStarted
    ? 'a turn has started'
    : aftermath.permissionSeen
      ? 'no turn has started, but a permission prompt showed'
      : 'no turn start has been seen'
  const report = aftermath.lastReport
  const last = report
    ? `its last status report was ${REPORT_WORDS[report.status]}, ${seconds(Math.abs(report.at - enteredAt))} ${report.at < enteredAt ? 'before' : 'after'} the Enter`
    : 'Orca has seen no status report from it'
  return `Since the Enter, ${seen}; ${last}.`
}

function seconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`
}

function describeHold(hold: RuntimeTerminalPromptSubmitHold): string {
  return hold === 'terminal-input'
    ? 'someone typed into its terminal after the paste'
    : `a dialog showed on its screen (${hold})`
}
