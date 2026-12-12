import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  loadWslMoveFence,
  WslMoveProjectFencedError
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

vi.mock('../../../runtime/terminal/stop/terminal-update-admission', () => ({
  // The restored pane's session is still running in the daemon.
  isDaemonSessionProvenLive: async () => true
}))

const { assertWorkspaceAcceptsNewPty } = await import('./spawn-cwd')

const MOVED_WORKTREE = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'
const OTHER_WORKTREE = 'repo-2::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-2'

describe("a terminal for a moved project's old copy", () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'spawn-cwd-wsl-moved-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'spawn-cwd-wsl-none-'))
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture('m0', 'retained', {}, { repoIds: ['repo-1'] })
    )
    loadWslMoveFence(userDataPath)
  })
  afterEach(() => {
    loadWslMoveFence(emptyPath)
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  it('never reattaches here through the bridge, even to a session the daemon still runs', async () => {
    await expect(
      Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, MOVED_WORKTREE, 'session-live'))
    ).rejects.toBeInstanceOf(WslMoveProjectFencedError)
  })

  // A same-id twin over SSH is another machine's project; only this machine's copy moved.
  it("leaves an SSH twin's terminals of the moved project alone", async () => {
    await expect(
      Promise.resolve(
        assertWorkspaceAcceptsNewPty(
          undefined,
          MOVED_WORKTREE,
          'session-live',
          undefined,
          undefined,
          'ssh-target-1'
        )
      )
    ).resolves.toBeUndefined()
  })

  it('leaves terminals of projects that did not move alone', async () => {
    await expect(
      Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, OTHER_WORKTREE, 'session-live'))
    ).resolves.toBeUndefined()
  })
})
