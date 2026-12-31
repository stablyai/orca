import type { WorktreeBasePollEvent } from '../base-directory/worktree-base-directory-poller'

type GitStatQuery = {
  owner: number
  commonDirPath: string
  previous?: number
  includePrimary: boolean
  statusRefPaths: readonly string[]
}

export type WorktreeStatQuery =
  | (GitStatQuery & {
      type: 'git-common'
      forceFullScan: boolean
      reconcile: boolean
      pokeCursor?: number
    })
  | (GitStatQuery & { type: 'git-primary' })
  | { type: 'directory'; path: string }
  | { type: 'folder-markers'; paths: string[] }

export type WorktreeStatResult =
  | {
      type: 'git-common'
      revision: number
      reset: boolean
      events: WorktreeBasePollEvent[]
      didFullScan: boolean
      dirGateMissed: boolean
      rootStatMissing: boolean
      /** True when `commonDirPath` itself returned ENOENT/ENOTDIR (deleted/unmounted repo, not merely 0 linked worktrees). */
      commonDirMissing?: boolean
      rootIdentity: string | null
      pokeCursor?: number
      sweepSlices?: number
    }
  | { type: 'git-primary'; revision: number; reset: boolean; events: WorktreeBasePollEvent[] }
  | { type: 'directory'; exists: boolean }
  | { type: 'folder-markers'; signatures: [index: number, signature: string][] }
