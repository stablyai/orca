import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV_ID = 'env-overlay-patch'
const WS = 'repo-r::/srv/ws-1'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('tells the sender whether its overlay patch was taken, even when it changed nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-overlay-patch-'))
  dirs.push(dir)
  const partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(dir)
  await partitions.ready()
  // An environment that keeps no desktop overlay: the window must keep the patch and retry.
  expect(partitions.applyDesktopOverlayPatch('env-unknown', 'main', { draftsRemove: ['x'] })).toBe(
    false
  )
  const workspace: PublishedWorkspaceLayout = {
    worktreeId: WS,
    groups: [],
    tabs: [],
    editorFiles: [],
    browserTabs: []
  }
  partitions.setHandoverSettled(ENV_ID, true, { [WS]: workspace })
  expect(partitions.applyDesktopOverlayPatch(ENV_ID, 'main', { draftsRemove: ['x'] })).toBe(true)
  partitions.dispose()
})
