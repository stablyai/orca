import type { ComparedCopy, CopyCandidate, TrashedCopy } from './codex-account-copy-checks'
import type { CopiesTally } from './codex-account-copies-tally'

/**
 * One call at a time between the cleanup and its worker: per home, list the copies, then per batch
 * move them to the trash (under the lock), compare them, and delete or put back each one.
 */
export type CodexAccountCopiesRequest =
  | {
      op: 'list'
      accountHome: string
      storeHome: string
      managedAccountsRoot: string
      maxBytes: number
      launchBytes: number
      oversizedTurn: boolean
      deadline: number
    }
  | {
      op: 'trash'
      accountHome: string
      copies: CopyCandidate[]
      /** Codex's thread-writer-locks folders whose coordination the caller holds right now. */
      lockFolders: string[]
    }
  /** Whole files only: past `deadline` no new compare starts, and the rest go back. */
  | { op: 'compare'; accountHome: string; copies: TrashedCopy[]; deadline: number }
  /** `remove`: compared copies the open and ACL checks cleared; `back`: the ones they didn't. */
  | {
      op: 'finish'
      accountHome: string
      remove: ComparedCopy[]
      back: TrashedCopy[]
      backAs: 'open' | 'busy'
    }
  /** Once per home after its batches: saves newly differing copies, removes emptied folders. */
  | { op: 'prune'; accountHome: string; storeHome: string }

export type CodexAccountCopiesResponse =
  | { ok: true; op: 'list'; candidates: CopyCandidate[]; tally: CopiesTally }
  | { ok: true; op: 'trash'; trashed: TrashedCopy[]; tally: CopiesTally }
  | { ok: true; op: 'compare'; passed: ComparedCopy[]; tally: CopiesTally; bytesRead: number }
  | { ok: true; op: 'finish'; tally: CopiesTally }
  | { ok: true; op: 'prune' }
  | { ok: false; message: string }
