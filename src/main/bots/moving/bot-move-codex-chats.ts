// A Codex chat as a move carries it: its rollout and every rollout it reads earlier turns from
// (`session_meta.history_base`, a fork's parent), byte for byte. Codex resumes a thread from a
// rollout anywhere in its home's sessions, and Orca opens the thread with the new home as its folder,
// so nothing is rewritten: a fork reads its parent up to a byte offset, which a rewrite would break.
import { realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { readRolloutHeader } from '../../codex/history/cleanup/codex-rollout-history-base-header'
import { codexHistorySources } from '../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { CODEX_ROLLOUT_HOME_PATH } from './bot-move-chats'

// A lineage longer than this is not a chat's: refused rather than walked.
const MAX_ROLLOUTS = 1000

/** A Codex chat's rollout in the package. */
export function botMoveCodexRolloutPath(chat: { sessionId: string }, homePath: string): string {
  return `chat/${chat.sessionId}/codex/${homePath}`
}

/** Every rollout the chat reads, its own first, each with its path in Codex's home. */
export async function readCodexChatRollouts(
  transcriptPath: string
): Promise<{ sourcePath: string; homePath: string }[]> {
  // A bridged link names its source; the file itself is what moves.
  const leaf = await realpath(transcriptPath)
  // <home>/<sessions|archived_sessions>/<yyyy>/<mm>/<dd>/rollout-*.jsonl
  const store = resolve(leaf, '../../../..')
  const home = dirname(store)
  const sources = await codexHistorySources(leaf, [store])
  const found: { sourcePath: string; homePath: string }[] = []
  let current: string | null = sources.path
  while (current !== null) {
    const homePath = relative(home, current).split(sep).join('/')
    if (
      found.some((entry) => entry.sourcePath === current) ||
      !CODEX_ROLLOUT_HOME_PATH.test(homePath) ||
      found.length >= MAX_ROLLOUTS
    ) {
      throw new Error('The Codex conversation’s history lineage is invalid.')
    }
    found.push({ sourcePath: current, homePath })
    const header = await readRolloutHeader(current)
    if (header.kind !== 'settled') {
      throw new Error('A Codex conversation file is unreadable.')
    }
    current = header.base ? await sources.resolve(header.base) : null
  }
  return found
}

/** Where a carried rollout goes on this computer: the same place under Codex's home here. */
export function codexRolloutDestination(codexHome: string, homePath: string): string {
  return join(codexHome, ...homePath.split('/'))
}
