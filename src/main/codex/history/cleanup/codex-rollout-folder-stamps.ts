import type { FolderStampStat } from './codex-rollout-path-probes'

// A listing this close to a folder's stamp repeats: a later change in the same clock tick would
// leave the stamp as it was. Whole-second stamps come from a coarse filesystem (FAT stamps every
// 2 s); finer ones still tick with the system timer (Linux about 4 ms, Windows about 16 ms).
const COARSE_STAMP_SLACK_MS = 2000
const FINE_STAMP_SLACK_MS = 100

function slackFor(entry: Pick<FolderStampStat, 'mtimeNs'>): number {
  return entry.mtimeNs % 1_000_000_000n === 0n ? COARSE_STAMP_SLACK_MS : FINE_STAMP_SLACK_MS
}

type Stamp = { mtimeMs: number; mtimeNs: bigint; identity: string; settled: boolean }

/** What a stamp needs from a folder's stat: a folder replaced whole (a restore) is a new one. */
export type FolderStat = FolderStampStat

export type OwnFolderMutation = {
  folder: string
  fileName: string
  before: FolderStat | null
  after: FolderStat | null
}

const identityOf = (entry: FolderStat): string => `${entry.dev}:${entry.ino}`

/** Current: the last listing still shows every entry. Unsettled: listed too close to this stamp. */
export type CodexRolloutFolderState = 'current' | 'unsettled' | 'changed'

export type CodexRolloutFolderStamps = {
  state(folder: string, entry: FolderStat): CodexRolloutFolderState
  /** How long until a listing of a folder with this stamp would be settled. */
  unsettledFor(entry: FolderStat): number
  /** `statAt`: when the stat taken before the listing ran. */
  listed(folder: string, entry: FolderStat, statAt: number): void
  /** Advances a settled stamp across our own unlink when nothing external changed it first. */
  noteOwnMutation(folder: string, before: FolderStat | null, after: FolderStat | null): void
}

/** Each listed folder's stamp: a folder whose stamp hasn't moved since needs no listing again. */
export function createCodexRolloutFolderStamps(): CodexRolloutFolderStamps {
  const stamps = new Map<string, Stamp>()
  return {
    state: (folder, entry) => {
      const stamp = stamps.get(folder)
      if (stamp?.mtimeNs !== entry.mtimeNs || stamp.identity !== identityOf(entry)) {
        return 'changed'
      }
      return stamp.settled ? 'current' : 'unsettled'
    },
    unsettledFor: (entry) => {
      const slack = slackFor(entry)
      return Math.min(slack + 1, Math.max(0, entry.mtimeMs + slack + 1 - Date.now()))
    },
    listed: (folder, entry, statAt) => {
      stamps.set(folder, {
        mtimeMs: entry.mtimeMs,
        mtimeNs: entry.mtimeNs,
        identity: identityOf(entry),
        settled: statAt - entry.mtimeMs > slackFor(entry)
      })
    },
    noteOwnMutation: (folder, before, after) => {
      if (!before || !after) {
        return
      }
      const stamp = stamps.get(folder)
      const identity = identityOf(after)
      if (
        stamp &&
        stamp.settled &&
        stamp.mtimeNs === before.mtimeNs &&
        stamp.identity === identityOf(before) &&
        stamp.identity === identity
      ) {
        stamps.set(folder, {
          mtimeMs: after.mtimeMs,
          mtimeNs: after.mtimeNs,
          identity,
          settled: true
        })
      }
    }
  }
}
