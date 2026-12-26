// The line a turn from a conversation with live work carries: which worker to send follow-ups to.
import { botWorkerRestLabel } from '#shared/bots/work/bot-work-list'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorkerState
} from '../../../shared/orchestration-session-workers'
import { BOT_ORCA_CLI } from '../turns/bot-orca-cli-command'
import {
  quotePosixDoubleQuotedUnlessPlain,
  quotePosixShellUnlessPlain
} from '../../../shared/shell/launch/shell-argument-quoting'
import type { BotWorkCheck } from './bot-work-types'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'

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
  cliCommand: string = BOT_ORCA_CLI
): string {
  const send = (dispatchId: string) =>
    `\`${cliCommand} orchestration send --to dispatch:${dispatchId}\``
  if (!worker) {
    return `[Orca: this conversation's worker is dispatch:${row.dispatchId}, whose state can't be read now. Unless \`SOUL.md\` has you do code work yourself, send code follow-ups on its work to it with ${send(row.dispatchId)} rather than starting a second worker; handle quick questions or small, clear local file edits/renames yourself; a new, unrelated code task may start a new worker.]`
  }
  const where = workspace ? ` in ${cleanBotWorkText(workspace.name)}` : ''
  const on = worker.hostName ? ` on ${cleanBotWorkText(worker.hostName)}` : ''
  const who = `worker "${cleanBotWorkText(worker.title)}"${worker.agent ? ` (${worker.agent})` : ''}${where}${on}, ${botWorkerRestLabel(worker) ?? STATE_WORDS[worker.state]}`
  if (worker.host !== 'local' && !sessionWorkerIsRunning(worker)) {
    // A paired server refuses `send` to a finished worker.
    const worktree = worker.worktreeId
      ? ` --worktree ${quotePosixShellUnlessPlain(`id:${worker.worktreeId}`)}`
      : ''
    return `[Orca: this conversation's worker was ${who}. Its server takes no follow-ups for it. Unless \`SOUL.md\` has you do code work yourself, start a new worker in its workspace for code follow-ups: \`${cliCommand} orchestration worker-start --on ${quotePosixDoubleQuotedUnlessPlain(cleanBotWorkText(worker.hostName ?? worker.host))}${worktree} --spec '...'\`.]`
  }
  return `[Orca: this conversation's worker is ${who}. Unless \`SOUL.md\` has you do code work yourself, send code follow-ups on its work to it with ${send(worker.dispatchId)} rather than starting a second worker; handle quick questions or small, clear local file edits/renames yourself without messaging it (unless it is actively editing those exact files or you are asked to tell it); a new, unrelated code task may start a new worker.]`
}
