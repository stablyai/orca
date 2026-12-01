import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createCodexRolloutFolderRelists,
  resolveCodexRolloutRoots
} from './codex-rollout-folder-relists'

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')

let root: string

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('createCodexRolloutFolderRelists', () => {
  it('consumes ownMutated on first listing so unsettled churn hits RELISTS_PER_SWEEP', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-relists-'))
    const home = join(root, 'codex')
    const archived = join(home, 'archived_sessions')
    mkdirSync(archived, { recursive: true })
    utimesSync(archived, WRITTEN, WRITTEN)

    const relists = createCodexRolloutFolderRelists()
    const { roots } = await resolveCodexRolloutRoots([home], new Set())
    const archiveRoot = roots.find((entry) => entry.archive)!
    const stamp = await relists.beforeWalk(archiveRoot, [])
    stamp()

    // One own unlink marks archived_sessions, then continuous unsettled mtime churn follows
    // with sawNewEntry: false (e.g., compressing or renaming already-seen rollouts).
    relists.noteOwnUnlink([archiveRoot.path])

    let listCalls = 0
    let cappedAt = -1
    for (let attempt = 1; attempt <= 40; attempt += 1) {
      // ast-grep-ignore: test-no-wall-clock -- simulates continuous fresh unsettled folder mtime
      const fresh = new Date()
      utimesSync(archiveRoot.path, fresh, fresh)
      const outcome = await relists.relist(archiveRoot.path, async () => {
        listCalls += 1
        return { ok: true, sawNewEntry: false }
      })
      if (outcome === 'relistCap') {
        cappedAt = attempt
        break
      }
    }

    // 1 own-unlink listing + 25 external relist tokens = 26 listings before relistCap.
    expect(listCalls).toBe(26)
    expect(cappedAt).toBe(27)
  })
})
