// The line a turn from a conversation with live work carries: which worker to send follow-ups to.
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorkerState
} from '../../shared/orchestration-session-workers'
<<<<<<< HEAD
import { quoteArgument } from '../../shared/orchestration/mailbox/orchestration-report-follow-up'
import { BOT_TOPO_CLI } from './bot-preamble'
=======
import { BOT_ORCA_CLI } from './bot-preamble'
import {
  quotePosixDoubleQuotedUnlessPlain,
  quotePosixShellUnlessPlain
} from '../../shared/shell/launch/shell-argument-quoting'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import type { BotWorkCheck } from './bot-work-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

const STATE_WORDS: Record<OrchestrationSessionWorkerState, string> = {
  working: 'still working',
  completed: 'finished',
  failed: 'finished with a failure',
  stopped: 'no longer running',
  unverifiable: 'out of contact'
}

/** One line, at most 120 characters; nothing in it reads as Topo's own brackets, quotes or code. */
export function cleanBotWorkText(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(/[[\]`"\s]+/g, ' ').trim(), 120)
}

export function botWorkTurnNote({ row, worker, workspace }: BotWorkCheck): string {
  const send = (dispatchId: string) =>
    `\`${BOT_TOPO_CLI} orchestration send --to dispatch:${dispatchId}\``
  if (!worker) {
    return `[Topo: this conversation's code work belongs to worker dispatch:${row.dispatchId}, whose state can't be read now. Send follow-ups on this work to it with ${send(row.dispatchId)}; a new, unrelated request may start a new worker.]`
  }
  const where = workspace ? ` in ${cleanBotWorkText(workspace.name)}` : ''
  const on = worker.hostName ? ` on ${cleanBotWorkText(worker.hostName)}` : ''
  const who = `worker "${cleanBotWorkText(worker.title)}"${worker.agent ? ` (${worker.agent})` : ''}${where}${on}, ${worker.idle ? 'idle' : STATE_WORDS[worker.state]}`
  if (worker.host !== 'local' && !sessionWorkerIsRunning(worker)) {
    // A paired server refuses `send` to a finished worker.
<<<<<<< HEAD
    const worktree = worker.worktreeId ? ` --worktree id:${worker.worktreeId}` : ''
    return `[Topo: this conversation's code work belongs to ${who}. Its server takes no follow-ups for it, so start a new worker in its workspace: \`${BOT_TOPO_CLI} orchestration worker-start --on ${quoteArgument(cleanBotWorkText(worker.hostName ?? worker.host))}${worktree} --spec '...'\`.]`
=======
    const worktree = worker.worktreeId
      ? ` --worktree ${quotePosixShellUnlessPlain(`id:${worker.worktreeId}`)}`
      : ''
    return `[Orca: this conversation's code work belongs to ${who}. Its server takes no follow-ups for it, so start a new worker in its workspace: \`${BOT_ORCA_CLI} orchestration worker-start --on ${quotePosixDoubleQuotedUnlessPlain(cleanBotWorkText(worker.hostName ?? worker.host))}${worktree} --spec '...'\`.]`
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  }
  return `[Topo: this conversation's code work belongs to ${who}. Send follow-ups on this work to it with ${send(worker.dispatchId)}; a new, unrelated request may start a new worker.]`
}
