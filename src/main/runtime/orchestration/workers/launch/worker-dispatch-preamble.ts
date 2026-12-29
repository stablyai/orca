import type { WorkerSelection } from '../../../../../shared/orchestration/workers/worker-settings'
import { agentOrcaCli, type OrcaCliName } from './orchestration-cli-command'
import {
  AGENT_MAIL_ANSWER_RULE,
  AGENT_MAIL_QUOTING_RULE
} from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import type { RuntimeAgentPromptWriteOptions } from '../../../terminal/input/agent-prompt-write-options'
import { ORCA_DISPATCH_PROMPT_LEAD_LINE } from '../../../../../shared/orchestration/workers/orca-dispatch-status-prompt'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { windowsSandboxCliEscalationRule } from '../../../../../shared/cli/windows-sandbox-cli-escalation'

export type PreambleParams = {
  configured?: WorkerSelection
  taskId: string
  // Dispatch ids fence completion authority across retries of one Task.
  dispatchId: string
  taskSpec: string
  /** A terminal handle, or a session's `orca_session_id:<id>`; a terminal handle is not printed. */
  coordinatorHandle: string
  /** The paired Orca's name when it coordinates this worker's Run from another computer. */
  coordinatedFrom?: string
  workerHandle: string
  devMode?: boolean
  // Packaged Linux desktops and WSL use orca-ide; other hosts retain their existing launcher.
  cliCommand?: OrcaCliName
  cliPath?: string
  agent?: string
  // Codex's Windows sandbox account cannot read Orca's install there (#49301).
  runsOnNativeWindows?: boolean
  // Antigravity's terminal sandbox blocks Orca runtime metadata/socket access (#55341).
  runsInAntigravity?: boolean
  // Supply actual preflight drift only; spurious warnings train workers to ignore stale-base evidence.
  baseDrift?: {
    base: string
    behind: number
    recentSubjects: string[]
  }
  // Prompt-returning agents should idle after completion; bare shells have no reusable agent prompt.
  workerKind?: 'prompt-returning-agent' | 'bare-shell'
  // Do not advertise delegation when depth enforcement will reject it.
  canDispatchSubWorkers?: boolean
  // Federated workers have no local Dispatch row to parent helpers.
  subWorkersInOwnRun?: boolean
  // Mail already in the Dispatch's mailbox, which no wake will announce.
  unreadMail?: boolean
}

/** A session address names a chat worker; any other handle is a terminal. */
function isSessionHandle(handle: string): boolean {
  return handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
}

/** A terminal coordinator's handle is not printed: workers splice a second term_ UUID into their own --from (#14570). */
function dispatchIdentityLines(params: PreambleParams): string {
  const configured = Object.entries(params.configured ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(' ')
  return [
    params.coordinatedFrom
      ? `You are coordinated from ${params.coordinatedFrom}. Your coordinator's address here is: ${params.coordinatorHandle}`
      : isSessionHandle(params.coordinatorHandle)
        ? `Your coordinator's Orca session ID is: ${params.coordinatorHandle}`
        : 'Your coordinator receives mail you send with no recipient.',
    `Your task ID is: ${params.taskId}`,
    ...(isSessionHandle(params.workerHandle)
      ? [`Your Orca session ID is: ${params.workerHandle}`]
      : []),
    ...(configured
      ? [`Configured ${configured}. If asked, quote these settings without guessing.`]
      : [])
  ].join('\n')
}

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

// Antigravity tries commands sandboxed first "unless mentioned otherwise"; stating the bypass up front avoids a failing turn per call.
// The file flags stay out of its auto-approval list: a bypassed CLI could mail any file the user can read (#71607).
function antigravitySandboxLine(cli: string, runsInAntigravity: boolean | undefined): string {
  if (!runsInAntigravity) {
    return ''
  }
  return `Run only these \`${cli} orchestration\` commands (\`check\`, \`ask\`, \`send\`, \`task-update\`, \`reply\`)
with the terminal sandbox bypassed (\`BypassSandbox: true\`); Antigravity's sandbox blocks Orca runtime access.
\`--body-file\` and \`--note-file\` can stop to ask the user, so keep \`--body\` and \`--note\` to one plain line without
apostrophes, backslashes, $, % or backticks. On Windows, put values and paths in double quotes, not single quotes.
For a longer report, write a file and add \`--report-path <path>\` to worker_done, with the key results in \`--body\`.
Only if your coordinator is on another computer, where it cannot open that path, send the report with \`--body-file <path>\`.

`
}

// Chat mail arrives directly; terminal workers need the check syntax so they never guess `check --from`.
function checkLines({
  chat,
  unreadMail,
  cli,
  workerHandle
}: {
  chat: boolean
  unreadMail?: boolean
  cli: string
  workerHandle: string
}): string {
  if (chat) {
    return unreadMail
      ? `  # Messages for this task arrive next, one at a time.

`
      : ''
  }
  const comment = unreadMail
    ? 'Messages for this task are waiting; read them'
    : 'When Orca says you have messages, read them'
  return `  # ${comment}:
  ${cli} orchestration check --terminal ${workerHandle}

`
}

// The three commands that carry this Dispatch's IDs. Both the full and the short form print these, so
// a change to one of them reaches both (#45461).
function askCommand(cli: string, params: PreambleParams): string {
  return `${cli} orchestration ask --from ${params.workerHandle} --question '<your question>'`
}

function escalationCommand(cli: string, params: PreambleParams): string {
  return `${cli} orchestration send --from ${params.workerHandle} --type escalation --subject 'Blocked: <reason>' --body '<details>' --task-id ${params.taskId} --dispatch-id ${params.dispatchId}`
}

function workerDoneCommand(cli: string, params: PreambleParams): string {
  return `${cli} orchestration send --from ${params.workerHandle} --type worker_done --subject '<short status>' --body '<3-sentence summary: what you did, what you found, what remains>' --task-id ${params.taskId} --dispatch-id ${params.dispatchId} --outcome succeeded`
}

// The one rule whose loss costs other people's work, so the short form repeats it for a worker that
// came back without the earlier text (#45461). Both forms print it from here.
function gitStashRule(): string {
  return 'Every worktree of a repository shares one `git stash`: set work aside with a WIP commit instead. Never run a bare `git stash pop`, `drop` or `clear`; restore your own entry with `git stash apply <sha>`.'
}

// The two worker_done rules whose loss costs the coordinator: a wrong outcome settles unfinished work
// as done, and a relative path does not open for the person. The full form says them in its command
// comments, wrapped to fit; the short form repeats them in these words for a worker that came back
// without the earlier text (#45461), and a test compares the two.
const WORKER_DONE_OUTCOME_RULE =
  '--outcome failed means only that you could not finish (e.g. no access to the repo). Finished work is succeeded even when results are bad (e.g. tests found bugs); list the problems in --body.'
const WORKER_DONE_FILE_PATH_RULE = 'Name any file you made for the user by its full path.'

// Place behavior rules beside CLI examples, where agent readers use them.
export function buildDispatchPreamble(params: PreambleParams): string {
  // Dev agents must reach the dev socket through orca-dev.
  const { cliCommand = 'orca' } = params
  // `cliPath` is `cliCommand`'s launcher, so a packaged app's path must not stand in for orca-dev.
  const cli =
    params.devMode && cliCommand !== 'orca-dev'
      ? 'orca-dev'
      : agentOrcaCli({ ...params, cliCommand })
  const chat = isSessionHandle(params.workerHandle)
  const surface = chat ? 'chat' : 'terminal'
  const postDoneInstructions = buildPostWorkerDoneInstructions({
    cli,
    workerKind: params.workerKind ?? 'prompt-returning-agent',
    chat
  })

  // Use one-line recipes across POSIX/PowerShell/cmd; fence comments and use plain reasons to avoid misleading Chat rendering (STA-8200).
  const header = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
${dispatchIdentityLines(params)}

The coordinator cannot see this ${surface}. Reach it with the \`${cli} orchestration\` commands
below: ask, report a blocker, and finish with one worker_done; it needs no progress mail unless
the task asks. An unthreaded status to your own coordinator is recorded passively and does not wake it when sent without --item.
Use task-update --note for progress. ${AGENT_MAIL_ANSWER_RULE}
Unless the task asks you to keep waiting, if your work is waiting on CI or a review, send worker_done now and say what is still pending; task waiting instructions override this rule.
${windowsSandboxLine(cli, params.runsOnNativeWindows, params.runsInAntigravity)}Do only this task, yourself unless the task or your agent's own settings or instructions call for subagents. Start no Orca helper workers unless the task asks.
${gitStashRule()}
Terminals you open with \`${cli} terminal create\` or \`split\` close with this worker; add --keep-open to one the user keeps.

=== CLI COMMANDS ===

${antigravitySandboxLine(cli, params.runsInAntigravity)}\`\`\`sh
${checkLines({ chat, unreadMail: params.unreadMail, cli, workerHandle: params.workerHandle })}  # ${AGENT_MAIL_QUOTING_RULE}
  # Ask the coordinator, then end your turn; Orca wakes you with the answer.
  # Never use a local question prompt such as AskUserQuestion; the
  # coordinator cannot see or answer it.
  ${askCommand(cli, params)}

  # Blocked, and the coordinator must act before you can continue:
  ${escalationCommand(cli, params)}

  # Finish: send exactly once. --body is three sentences: what you did, what
  # you found, what is left. --outcome failed means only that you could not
  # finish (e.g. no access to the repo). Finished work is succeeded even when
  # results are bad (e.g. tests found bugs); list the problems in --body.
  # Name any file you made for the user by its full path.
  # Add --files-modified or --report-path only with real values. You are
  # done when it confirms; if it fails, follow the recovery it prints.
  ${workerDoneCommand(cli, params)}

  # Optional passive progress for long runs: ${cli} orchestration task-update --from ${params.workerHandle} --note '<status>'
\`\`\`

${postDoneInstructions}`

  // Show real drift even below refusal threshold so workers notice stale artifacts early.
  const drift =
    params.baseDrift && params.baseDrift.behind > 0 ? buildDriftSection(params.baseDrift) : ''

  const subDispatch = params.canDispatchSubWorkers
    ? params.subWorkersInOwnRun
      ? buildOwnRunSubDispatchSection(cli)
      : buildSubDispatchSection(cli, params.workerHandle)
    : ''

  return `${header}${drift}${subDispatch}

=== TASK ===
${params.taskSpec}`
}

/** A follow-up for a chat that still holds an earlier full preamble (#45461): its rules stand from
 *  there, so only the new IDs, a recap of the key rules (ask, finish and how to choose the outcome,
 *  the shared `git stash`), the commands that carry the IDs and the task go. It prints the same
 *  command, sandbox, `git stash`, argument-quoting, outcome and file-path lines as
 *  `buildDispatchPreamble`, and keeps the prefix, task ID and TASK markers status previews read. */
export function buildHeldDispatchPreamble(params: PreambleParams): string {
  const cli = params.devMode ? 'orca-dev' : (params.cliCommand ?? 'orca')
  const chat = isSessionHandle(params.workerHandle)
  const surface = chat ? 'chat' : 'terminal'
  // The rules that matter most if the earlier ones are gone (a tools refresh whose resume opened a new
  // conversation), stated here so no command is needed. The quoting rule stays too: the reports and
  // questions a worker sends reach the shell as arguments. So do the outcome and file-path rules: the
  // coordinator reads the outcome as the result, and the person opens the named paths.
  return `You are working inside Orca, a multi-agent IDE. This is a new task for you, the same dispatched worker.
${dispatchIdentityLines(params)}

The worker instructions Orca gave you earlier in this ${surface} still apply; only this task
and its IDs are new. In short: the coordinator cannot see this ${surface}, so ask it with the
first command below and end your turn (never a local question prompt such as AskUserQuestion),
and finish with exactly one worker_done, then return to an idle prompt.
${WORKER_DONE_OUTCOME_RULE} ${WORKER_DONE_FILE_PATH_RULE}
${gitStashRule()}
${windowsSandboxLine(cli, params.runsOnNativeWindows, params.runsInAntigravity)}
${antigravitySandboxLine(cli, params.runsInAntigravity)}\`\`\`sh
${checkLines({ chat, unreadMail: params.unreadMail, cli, workerHandle: params.workerHandle })}  # ${AGENT_MAIL_QUOTING_RULE}
  ${askCommand(cli, params)}
  ${escalationCommand(cli, params)}
  ${workerDoneCommand(cli, params)}
\`\`\`

=== TASK ===
${params.taskSpec}`
}

export type DispatchPreambleSendOptions = Pick<
  RuntimeAgentPromptWriteOptions,
  | 'leadLine'
  | 'workerBrief'
  | 'acceptQueued'
  | 'observationTimeoutMs'
  | 'requestId'
  | 'inputKind'
  | 'beforeWrite'
>

export function dispatchPreambleSendOptions(requestId: string): DispatchPreambleSendOptions {
  // Why: a delayed provider hook must not revoke an accepted Dispatch.
  return {
    inputKind: 'orchestration',
    leadLine: ORCA_DISPATCH_PROMPT_LEAD_LINE,
    workerBrief: true,
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId
  }
}

export const TERMINAL_REDISPATCH_PARAGRAPH = `Do not exit the shell. More supervised work arrives here as a fresh preamble
and TASK block; follow it under its new Dispatch, using that preamble's --task-id and --dispatch-id.`

export const CHAT_REDISPATCH_PARAGRAPH = `More supervised work arrives in this chat as a fresh preamble and TASK
block; follow it under its new Dispatch, using that preamble's --task-id and --dispatch-id.`

function buildPostWorkerDoneInstructions({
  cli,
  workerKind,
  chat
}: {
  cli: string
  workerKind: NonNullable<PreambleParams['workerKind']>
  chat: boolean
}): string {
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
Handle a direct user request normally even though you previously ran as a worker.

${chat ? CHAT_REDISPATCH_PARAGRAPH : TERMINAL_REDISPATCH_PARAGRAPH}`
}

// Omit disabled delegation entirely; fence placeholders and separate closing rules so Chat rendering preserves the instructions.
function buildSubDispatchSection(cli: string, workerHandle: string): string {
  return `

=== SUB-DISPATCH ===
If the task asks for helper workers, start them here. They report to you: their
questions, escalations, and worker_done arrive in your own \`check\`, next to
your coordinator's mail.

\`\`\`sh
  ${cli} orchestration worker-start --from ${workerHandle} --spec "<sub-task>" --worktree current --agent <agent> --json
  # Answer a helper's question by its message ID:
  ${cli} orchestration reply --from ${workerHandle} --id <message_id> --body '<answer>'
\`\`\`

Wait until every helper has settled (worker_done, a failed start, stop, or
abandon) before reporting your own, and name any that failed. Nesting is
capped; your helpers may not be able to start helpers of their own.

---`
}

function buildOwnRunSubDispatchSection(cli: string): string {
  return `

=== SUB-DISPATCH ===
If the task asks for sub-workers, create your own Run first, then:

\`\`\`sh
  ${cli} orchestration run-create --objective "<what the sub-workers are for>" --json
  ${cli} orchestration task-create --spec "<sub-task>" --json
  ${cli} orchestration worker-start --task <task_id> --worktree current --agent <agent> --json
\`\`\`

Wait until every sub-worker has settled (worker_done, a failed start, stop, or
abandon) before reporting your own, and name any that failed. Nesting is
capped; your sub-workers may not be able to dispatch further.

---`
}

function buildDriftSection(drift: NonNullable<PreambleParams['baseDrift']>): string {
  const subjects = drift.recentSubjects.map((s) => `  - ${s}`).join('\n')
  return `

--- BASE DRIFT ---
Your worktree HEAD is ${drift.behind} commits behind ${drift.base}. The 5 most recent
subjects on ${drift.base} NOT in your worktree:
${subjects}

If any look relevant to your task, either pull them in (\`git pull --rebase
${drift.base}\` or equivalent) or escalate to the coordinator before starting.

---`
}
