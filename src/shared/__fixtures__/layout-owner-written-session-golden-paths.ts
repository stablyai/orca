// Representative workspace session written by the main-owned layout path, which release builds must restore unchanged.

import { join } from 'node:path'

export const LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH = join(
  __dirname,
  'layout-owner-written-session.json'
)

/** The fixture profile's registered git worktree (terminal-topology-profile-fixture.ts). */
export const LAYOUT_OWNER_WRITTEN_SESSION_WORKTREE_ID = 'repo-local::/fixture/local'
