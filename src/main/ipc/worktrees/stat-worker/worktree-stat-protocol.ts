import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'

export type WorktreeStatQuery =
  | {
      type: 'git-common'
      commonDirPath: string
      // Main holds the last accepted snapshot as bytes, including across worker restarts.
      previous?: Uint8Array
      includePrimary: boolean
      forceFullScan: boolean
      statusRefPaths: readonly string[]
      reconcile: boolean
      pokeCursor?: number
    }
  | {
      type: 'git-primary'
      commonDirPath: string
      previous?: Uint8Array
      includePrimary: boolean
      statusRefPaths: readonly string[]
    }
  | { type: 'directory'; path: string }
  | { type: 'folder-markers'; paths: string[] }

export type WorktreeStatResult =
  | {
      type: 'git-common'
      snapshot: Uint8Array
      events: WorktreeBasePollEvent[]
      didFullScan: boolean
      dirGateMissed: boolean
      rootMissing: boolean
      rootStatMissing: boolean
      pokeCursor?: number
    }
  | { type: 'git-primary'; snapshot: Uint8Array; events: WorktreeBasePollEvent[] }
  | { type: 'directory'; exists: boolean }
  | { type: 'folder-markers'; signatures: [index: number, signature: string][] }

export type WorktreeStatRequest = WorktreeStatQuery & { id: number }
export type WorktreeStatResponse = { id: number } & (
  | { ok: true; result: WorktreeStatResult }
  | { ok: false; error: string }
)
