// The line a turn from a conversation with live work carries: which worker to send follow-ups to.
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorkerState
} from '#shared/orchestration-session-workers'
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_ORCA_CLI } from '../turns/bot-orca-cli-command'
import {
  quotePosixDoubleQuotedUnlessPlain,
  quotePosixShell
} from '#shared/shell/launch/shell-argument-quoting'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { isSafeDisplayText, toSafeDisplayLine } from '#shared/text/display-text-safety'
import type { BotWorkCheck } from './bot-work-types'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const STATE_WORDS: Record<OrchestrationSessionWorkerState, string> = {
  working: 'still working',
  completed: 'finished',
  failed: 'finished with a failure',
  stopped: 'no longer running',
  unverifiable: 'out of contact'
}

const SAFE_DISPATCH_ID_RE = /^[A-Za-z0-9._-]{1,128}$/
const UNSAFE_REMOTE_ARG_RE = /[[\]`"$%!\u201C-\u201E]|\\(?=["$`\\]|$)/
const UNSAFE_SINGLE_QUOTED_WORKTREE_RE = /[[\]`"'$%!\u2018-\u201E]|\\$/

function isSafeRemoteCommandArg(value: string): boolean {
  return (
    value.length > 0 &&
    value === value.trim() &&
    isSafeDisplayText(value) &&
    !UNSAFE_REMOTE_ARG_RE.test(value)
  )
}

function formatRemoteWorktreeArg(worktreeId: string | null | undefined): string {
  if (!worktreeId) {
    return ''
  }
  if (isSafeRemoteCommandArg(worktreeId)) {
    return ` --worktree ${quotePosixDoubleQuotedUnlessPlain(`id:${worktreeId}`)}`
  }
  if (
    worktreeId === worktreeId.trim() &&
    isSafeDisplayText(worktreeId) &&
    !UNSAFE_SINGLE_QUOTED_WORKTREE_RE.test(worktreeId)
  ) {
    return ` --worktree ${quotePosixShell(`id:${worktreeId}`)}`
  }
  return ''
}

/** One line, at most 120 characters; nothing in it reads as Orca's own brackets, quotes or code. */
export function cleanBotWorkText(text: string): string {
  const safe = toSafeDisplayLine(stripAnsiEscapeSequences(text))
  return sliceAtGraphemeCodeUnitLimit(safe.replace(/[[\]`"\s]+/g, ' ').trim(), 120)
}

export function botWorkTurnNote(
  { row, worker, workspace }: BotWorkCheck,
  cliCommand: string = BOT_ORCA_CLI,
  choices: BotWorkChoices
): string {
  const { codeWork } = botWorkChoiceTexts(choices)
  const send = (dispatchId: string) =>
    `\`${cliCommand} orchestration send --to dispatch:${dispatchId}\``
  if (!worker) {
    if (!SAFE_DISPATCH_ID_RE.test(row.dispatchId)) {
      return "[Orca: this conversation's worker state can't be read now.]"
    }
    return `[Orca: this conversation's worker is dispatch:${row.dispatchId}, whose state can't be read now. ${codeWork.unreadableWorker(send(row.dispatchId))}]`
  }
  const where = workspace ? ` in ${cleanBotWorkText(workspace.name)}` : ''
  const on = worker.hostName ? ` on ${cleanBotWorkText(worker.hostName)}` : ''
  const agent = worker.agent ? cleanBotWorkText(worker.agent).replace(/[()]/g, '').trim() : ''
  const who = `worker "${cleanBotWorkText(worker.title)}"${agent ? ` (${agent})` : ''}${where}${on}, ${worker.idle ? 'idle' : STATE_WORDS[worker.state]}`
  const running = sessionWorkerIsRunning(worker)
  if (worker.host !== 'local' && !running) {
    // A paired server refuses `send` to a finished worker.
    const hostSelector =
      worker.hostName && isSafeRemoteCommandArg(worker.hostName)
        ? worker.hostName
        : isSafeRemoteCommandArg(worker.host)
          ? worker.host
          : null
    if (!hostSelector) {
      return `[Orca: this conversation's worker was ${who}. Its server takes no follow-ups for it.]`
    }
    const worktree = formatRemoteWorktreeArg(worker.worktreeId)
    const start = `\`${cliCommand} orchestration worker-start --on ${quotePosixDoubleQuotedUnlessPlain(hostSelector)}${worktree} --spec '...'\``
    return `[Orca: this conversation's worker was ${who}. Its server takes no follow-ups for it. ${codeWork.finishedPairedWorker(start)}]`
  }
  if (!SAFE_DISPATCH_ID_RE.test(worker.dispatchId)) {
    return `[Orca: this conversation's worker is ${who}.]`
  }
  return `[Orca: this conversation's worker is ${who}. ${codeWork.knownWorker(send(worker.dispatchId), running)}]`
}
