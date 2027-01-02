import { expect, it } from 'vitest'
import {
  LEAF_A,
  PTY_A,
  setupMainOwnedWorkspace,
  TAB_ID,
  WORKTREE_ID
} from '../layout/main-owned-workspace-runtime-fixture'

const SETUP = 'bash /r/setup-runner.sh && exit 79'

async function tabStaysAfterExit(command: string, exitCode: number): Promise<boolean> {
  const { runtime, session } = await setupMainOwnedWorkspace()
  runtime.parts.records.noteTerminalSpawnCommit({ id: PTY_A, incarnationId: 'run-1' })
  runtime.parts.registry.registerPty(PTY_A, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_A,
    incarnationId: 'run-1',
    freshSpawn: true
  })
  runtime.parts.records.noteTerminalSpawnCommand(PTY_A, command)
  await runtime.parts.exits.onPtyExit(PTY_A, exitCode, 'run-1')
  return session().tabsByWorktree[WORKTREE_ID]?.some((tab) => tab.id === TAB_ID) === true
}

it('closes an untouched setup tab only when its own success clause ended the shell', async () => {
  expect(await tabStaysAfterExit(SETUP, 79)).toBe(false)
  // Setup failed, or the shell quit before setup reached it: the error must stay readable.
  expect(await tabStaysAfterExit(SETUP, 1)).toBe(true)
  expect(await tabStaysAfterExit(SETUP, 0)).toBe(true)
  expect(await tabStaysAfterExit('bash /r/setup-runner.sh', 79)).toBe(true)
})
