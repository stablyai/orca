// Which GitHub account each chat's agent was started with. Its environment says so, and the daemon
// that keeps it from one run of Orca to the next hands the same back.
import { noteChatStart } from '../../runtime/orchestration/workers/launch/worker-without-github-mark'

/** The GitHub id of the account; only where the chat's bot has one. */
export const BOT_GITHUB_ACCOUNT_ENV = 'ORCA_BOT_GITHUB_ACCOUNT'
export const NO_ACCOUNT = 'none'

// Every chat, as a forgotten one would keep an account that is no longer its bot's.
const started = new Map<string, { account: string | null; revision: number }>()

export const startedAccount = (sessionId: string) => started.get(sessionId)

/** `account` is null for an agent that never has a bot's; `revision`: of the accounts, where it is known. */
export const noteStartedAccount = (sessionId: string, account: string | null, revision = -1) =>
  void started.set(sessionId, { account, revision })

export function withAccountNote<K extends { note?: string }>(
  keep: K | undefined,
  env: Readonly<Record<string, string | undefined>>
): K | undefined {
  const account = env[BOT_GITHUB_ACCOUNT_ENV]
  return keep && account ? { ...keep, note: `gh=${account} ${keep.note ?? ''}` } : keep
}

/** A kept agent runs on with what it was started with, whatever this launch of its chat would give it.
 *  Returns the note without the account. */
export function readAccountNote(sessionId: string, note: string | undefined): string | undefined {
  const [words = '', account = NO_ACCOUNT] = /^gh=(\S+) /.exec(note ?? '') ?? []
  const launched = started.get(sessionId)?.account
  if (launched !== null && launched !== account) {
    noteStartedAccount(sessionId, account)
    noteChatStart(sessionId, false)
  }
  return note?.slice(words.length)
}
