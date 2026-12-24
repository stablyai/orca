import { AGENT_MAIL_ANSWER_RULE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import { windowsSandboxCliEscalationRule } from '../../../../../shared/cli/windows-sandbox-cli-escalation'

/**
 * Everything the stable prefix may depend on. No Task, Dispatch, session or model value belongs here:
 * agents' prompt caches reuse only a byte-identical prefix, so one per-dispatch value up front makes
 * every brief pay for the whole preamble again (#76331).
 */
export type DispatchPreambleStablePrefixConfig = {
  cli: string
  chat: boolean
  workerKind: 'prompt-returning-agent' | 'bare-shell'
  runsOnNativeWindows?: boolean
  runsInAntigravity?: boolean
}

export const TERMINAL_REDISPATCH_PARAGRAPH = `Do not exit the shell. More supervised work arrives here as a fresh preamble
and TASK block; follow it under its new Dispatch, using that preamble's --task-id and --dispatch-id.`

export const CHAT_REDISPATCH_PARAGRAPH = `More supervised work arrives in this chat as a fresh preamble and TASK
block; follow it under its new Dispatch, using that preamble's --task-id and --dispatch-id.`

function windowsSandboxLine(
  cli: string,
  runsOnNativeWindows: boolean | undefined,
  runsInAntigravity: boolean | undefined
): string {
  // Antigravity gets its own closed-list BypassSandbox instruction below; avoid a second blanket escalation rule.
  return runsOnNativeWindows && !runsInAntigravity
    ? `${windowsSandboxCliEscalationRule(cli, 'worker_done')}\n`
    : ''
}

function buildPostWorkerDoneInstructions({
  cli,
  workerKind,
  chat
}: Pick<DispatchPreambleStablePrefixConfig, 'cli' | 'workerKind' | 'chat'>): string {
  // Redispatch arrives as new input; post-completion inbox polling looks hung. Chats have no shell to exit.
  if (workerKind === 'bare-shell' && !chat) {
    return `=== AFTER YOU SEND worker_done ===

worker_done ends your turn for this task. Do NOT start other work,
do NOT run a sleep/poll loop, and do NOT keep calling
\`${cli} orchestration check\`.

Exit the shell after completion. Bare-shell workers have no idle agent prompt
for Orca to reuse.`
  }

  return `=== AFTER YOU SEND worker_done ===

worker_done ends your turn for this task: return to an idle prompt. Do NOT
start other work, do NOT run a sleep/poll loop, and do NOT keep calling
\`${cli} orchestration check\`.

A direct instruction from the user takes precedence over this idle rule: it is
new work, so do it without the settled task or Dispatch IDs.
Never refuse a direct user request because you were a worker.

${chat ? CHAT_REDISPATCH_PARAGRAPH : TERMINAL_REDISPATCH_PARAGRAPH}`
}

/** The rules every worker of one kind on one host shares, byte for byte; the brief's per-dispatch part follows it. */
export function buildDispatchPreambleStablePrefix(
  config: DispatchPreambleStablePrefixConfig
): string {
  const { cli, chat } = config
  return `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.

The coordinator cannot see this ${chat ? 'chat' : 'terminal'}. Reach it with the \`${cli} orchestration\` commands
below: ask, report a blocker, and finish with one worker_done; it needs no progress mail unless
the task asks. An unthreaded status to your own coordinator is recorded passively and does not wake it when sent without --item.
Use task-update --note for progress. ${AGENT_MAIL_ANSWER_RULE}
Unless the task asks you to keep waiting, if your work is waiting on CI or a review, send worker_done now and say what is still pending; task waiting instructions override this rule.
${windowsSandboxLine(cli, config.runsOnNativeWindows, config.runsInAntigravity)}Do only this task, yourself: no subagents or helper workers unless the task asks.
Terminals you open with \`${cli} terminal create\` or \`split\` close with this worker; add --keep-open to one the user keeps.

${buildPostWorkerDoneInstructions(config)}`
}
