// A moved project's chat keeps the location its retained row gave it once that row is gone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { WSL_MOVER_DISTRO } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

class LocationProbe extends OrcaRuntimeService {
  location(selector: string) {
    return this.resolveStructuredAgentSessionLocation(selector)
  }
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it("resolves a moved chat's location from the record when its retained row is gone", async () => {
  const seeded = await seedRecordedWslMove()
  cleanups.push(seeded.cleanup)
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-location-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(closeTrackedTopologyStores)
  const runtime = new LocationProbe(await openTopologyStore(dir))

  await expect(runtime.location(`id:${MOVED_REPO_WORKTREE_ID}`)).resolves.toEqual({
    executionHostId: 'local',
    wslDistro: WSL_MOVER_DISTRO,
    workspaceId: MOVED_REPO_WORKTREE_ID,
    workspaceKind: 'git-worktree'
  })
})
