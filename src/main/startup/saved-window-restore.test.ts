import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WSL_MOVE_CUTOVER_PHASES } from '../../shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'

const savedWindow = vi.hoisted(() => ({
  windowKey: 'win-project',
  kind: 'project',
  payload: {
    v: 1,
    claims: [{ kind: 'project', hostId: 'local', repoId: 'repo-1' }],
    view: { activeWorkspace: null, activeRepoId: 'repo-1' }
  }
}))
vi.mock('../window/window-list/app-window-list-coordinator', () => ({
  appWindowList: { initialize: async () => [savedWindow] }
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({ wslHostsServing: () => true }))

import { beginSavedWindowRestore } from './saved-window-restore'

it('reopens a window saved before a WSL move on the project the move took to the host', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'saved-window-restore-'))
  try {
    const committed = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
    for (const phase of WSL_MOVE_CUTOVER_PHASES.slice(0, committed + 1)) {
      writeWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', phase))
    }
    const beginRestore = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore only calls beginRestore.
    const runtime = { windowOwnership: { beginRestore } } as never

    beginSavedWindowRestore(runtime, '/profile', userDataPath)

    await expect(beginRestore.mock.calls[0][0]).resolves.toMatchObject([
      { payload: { claims: [{ kind: 'project', hostId: 'runtime:wsl%3AUbuntu' }] } }
    ])
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
