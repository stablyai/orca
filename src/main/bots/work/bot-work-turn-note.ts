// The line a turn from a conversation with live work carries: which worker to send follow-ups to.
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorkerState
} from '#shared/orchestration-session-workers'
import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_ORCA_CLI } from '../turns/bot-orca-cli-command'
import {
  quotePosixDoubleQuotedUnlessPlain,
  quotePosixShellUnlessPlain
} from '#shared/shell/launch/shell-argument-quoting'
import type { BotWorkCheck } from './bot-work-types'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const STATE_WORDS: Record<OrchestrationSessionWorkerState, string> = {
  working: 'still working',
  completed: 'finished',
  failed: 'finished with a failure',
  stopped: 'no longer running',
  unverifiable: 'out of contact'
}

/** One line, at most 120 characters; nothing in it reads as Orca's own brackets, quotes or code. */
export function cleanBotWorkText(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(/[[\]`"\s]+/g, ' ').trim(), 120)
}

export function botWorkTurnNote(
  { row, worker, workspace }: BotWorkCheck,
  cliCommand: string = BOT_ORCA_CLI,
  choices: BotWorkChoices = BOT_WORK_CHOICE_DEFAULTS
): string {
  const { codeWork } = botWorkChoiceTexts(choices)
  const send = (dispatchId: string) =>
    `\`${cliCommand} orchestration send --to dispatch:${dispatchId}\``
  if (!worker) {
    return `[Orca: this conversation's worker is dispatch:${row.dispatchId}, whose state can't be read now. ${codeWork.unreadableWorker(send(row.dispatchId))}]`
  }
  const where = workspace ? ` in ${cleanBotWorkText(workspace.name)}` : ''
  const on = worker.hostName ? ` on ${cleanBotWorkText(worker.hostName)}` : ''
  const who = `worker "${cleanBotWorkText(worker.title)}"${worker.agent ? ` (${worker.agent})` : ''}${where}${on}, ${worker.idle ? 'idle' : STATE_WORDS[worker.state]}`
  const running = sessionWorkerIsRunning(worker) && !worker.idle
  if (worker.host !== 'local' && !sessionWorkerIsRunning(worker)) {
    // A paired server refuses `send` to a finished worker.
    const worktree = worker.worktreeId
      ? ` --worktree ${quotePosixShellUnlessPlain(`id:${worker.worktreeId}`)}`
      : ''
    const start = `\`${cliCommand} orchestration worker-start --on ${quotePosixDoubleQuotedUnlessPlain(cleanBotWorkText(worker.hostName ?? worker.host))}${worktree} --spec '...'\``
    return `[Orca: this conversation's worker was ${who}. Its server takes no follow-ups for it. ${codeWork.finishedPairedWorker(start)}]`
  }
  return `[Orca: this conversation's worker is ${who}. ${codeWork.knownWorker(send(worker.dispatchId), running)}]`
}
