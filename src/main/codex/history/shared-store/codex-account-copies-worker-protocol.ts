import type { ComparedCopy, CopyCandidate, TrashedCopy } from './codex-account-copy-checks'
import type { CopiesTally } from './codex-account-copies-tally'
import type { VolumeVerdict } from '../../../filesystem/local-volume-check'

/**
 * One call at a time between the cleanup and its worker: per home, list the copies, then per batch
 * move them to the trash (under the lock), compare them, and delete or put back each one.
 */
export type CodexAccountCopiesRequest =
  /** The worst volume verdict of `paths` (each resolved), probed on the worker. */
  | {
      op: 'volume'
      paths: string[]
      /** Where the worker puts its running probes' PIDs, so a stopped run can kill them. */
      probes: Int32Array
    }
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
      /** Codex's thread-writer-locks folders whose coordination the worker takes for the moves. */
      lockFolders: string[]
      /** The longest the hold may last, from asking for it. */
      holdMs: number
      /** Where the worker puts the lock helper's PID, so a stuck move's lock can be let go. */
      helperPid: Int32Array
    }
  /** Whole files only: past `deadline` no new compare starts, and the rest go back. */
  | {
      op: 'compare'
      accountHome: string
      storeHome: string
      copies: TrashedCopy[]
      deadline: number
    }
  /** `remove`: compared copies the open and ACL checks cleared; `back`: the ones they didn't. */
  | {
      op: 'finish'
      accountHome: string
      remove: ComparedCopy[]
      back: TrashedCopy[]
      backAs: 'open' | 'busy'
    }
  /** Once per home after its batches: saves newly differing copies, removes emptied folders. */
  /** `folders`: home-relative folders this launch moved copies out of. */
  | { op: 'prune'; accountHome: string; folders: string[] }

export type CodexAccountCopiesResponse =
  | { ok: true; op: 'volume'; verdict: VolumeVerdict }
  | { ok: true; op: 'list'; candidates: CopyCandidate[]; tally: CopiesTally }
  | {
      ok: true
      op: 'trash'
      trashed: TrashedCopy[]
      tally: CopiesTally
      /** How long coordination was held; null when it wasn't taken. */
      heldMs: number | null
    }
  | { ok: true; op: 'compare'; passed: ComparedCopy[]; tally: CopiesTally; bytesRead: number }
  | { ok: true; op: 'finish'; tally: CopiesTally }
  | { ok: true; op: 'prune' }
  | { ok: false; message: string }
