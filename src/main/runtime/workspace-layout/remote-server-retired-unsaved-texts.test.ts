// What happens to a paired server's stored unsaved texts when its connection is retired.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const ENV = 'env-retired'
const WS = 'repo::/ws'
const FILE = '/ws/a.txt'

let profileDir: string
let layouts: RemoteServerLayoutManager

async function launch(): Promise<void> {
  layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  layouts.partitions.initialize(profileDir, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: () => getDefaultWorkspaceSession()
  })
  await layouts.partitions.ready()
}

const storedTexts = () =>
  layouts.partitions
    .readLastSeenSession(toRuntimeExecutionHostId(ENV), getDefaultWorkspaceSession())
    ?.openFilesByWorktree?.[WS]?.map((file) => file.dirtyDraftContent) ?? []

/** The app's own connection status for the server, which closing the connection retires. */
const connection = (pairingRevision: number): RuntimeHostStatusOwner =>
  new RuntimeHostStatusOwner({
    environmentId: ENV,
    pairingRevision,
    request: () => new Promise(() => {}),
    verified: () => true,
    publish: (snapshot) => layouts.handleStatus(snapshot)
  })

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'orca-retired-texts-'))
  await launch()
  layouts.partitions.onPureClientActivated(ENV)
  layouts.partitions.setHandoverSettled(
    ENV,
    true,
    { [WS]: { worktreeId: WS, groups: [], tabs: [], editorFiles: [], browserTabs: [] } },
    getDefaultWorkspaceSession()
  )
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsSet: {
      [pureClientDraftTabKey(WS, FILE)]: {
        filePath: FILE,
        relativePath: 'a.txt',
        worktreeId: WS,
        language: 'plaintext',
        dirtyDraftContent: 'typed'
      }
    }
  })
})

afterEach(() => {
  layouts.partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each([
  ['pairing the same server again', 2],
  ['Disconnect and then Connect', 1]
])('keeps the unsaved texts over %s, also after a restart', async (_, nextRevision) => {
  expect(storedTexts()).toEqual(['typed'])
  connection(1).dispose()
  connection(nextRevision).activate()
  expect(storedTexts()).toEqual(['typed'])

  layouts.partitions.dispose()
  await launch()
  expect(storedTexts()).toEqual(['typed'])
})

it('drops the unsaved texts of a removed server', async () => {
  connection(1).dispose()
  layouts.forgetEnvironment(ENV, { removeLastSeen: true })
  layouts.partitions.dispose()
  await launch()
  expect(storedTexts()).toEqual([])
})
