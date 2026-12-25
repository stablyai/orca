import { expect, it } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { OrcaRuntimeService } from '../../orca-runtime'

it('rebuilds the complete terminal list after overlapping spawns release the workspace', async () => {
  const runtime = new OrcaRuntimeService(null)
  const workspace = hostWorktreeTarget({ id: 'workspace', hostId: 'local' })
  runtime.registerPty('existing', workspace.id)
  const first = await runtime.acquireWorktreeTerminalSpawn(workspace)
  const second = await runtime.acquireWorktreeTerminalSpawn(workspace)

  const listing = runtime.listTerminals(undefined, undefined, { waitForSpawns: true })
  await expect(runtime.listTerminals()).rejects.toThrow('terminal_surface_ownership_unavailable')
  first()
  runtime.registerPty('new', workspace.id)
  second()
  expect((await listing).terminals.map((terminal) => terminal.ptyId).sort()).toEqual([
    'existing',
    'new'
  ])
})
