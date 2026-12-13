import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'

const PTY_ID = 'pty-folder-live'

let folder: string | undefined
afterEach(() => {
  if (folder) {
    rmSync(folder, { recursive: true, force: true })
    folder = undefined
  }
})

it('includes the target folder workspace when refreshing liveness for exact stop', async () => {
  const folderPath = mkdtempSync(join(tmpdir(), 'orca-folder-exact-stop-'))
  folder = folderPath
  const workspace = storeFolderWorkspace({
    id: 'ws',
    projectGroupId: 'group',
    folderPath
  })
  const live = new Set([PTY_ID])
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: (id) => (id === workspace.id ? workspace : undefined)
    })
  )
  await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => [...live].map((id) => ({ id, cwd: folderPath, title: '' })),
    stopAndWait: async (ptyId) => {
      live.delete(ptyId)
      return true
    }
  })

  const result = await runtime.stopExactTerminalsForWorktree('folder:ws', [PTY_ID])

  expect(result).toEqual({
    stopped: 1,
    stoppedPtyIds: [PTY_ID],
    livePtyIds: [PTY_ID],
    postStopVerified: true
  })
  expect(live.size).toBe(0)
})
