// A workspace that stayed at the move reaches the host only when the host's Git lists its folder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  noteWslHostWorktreeListing,
  setWslHostWorktreeListingListener
} from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { removeCommittedWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import type * as HandOver from './wsl-move-staying-hand-over'

const ENV = 'wsl:Ubuntu'
const LOCAL_ID = 'app::Z:\\trees\\wt'
const HOST_ID = 'app::/mnt/z/trees/wt'
const HOST_FILE = '/mnt/z/trees/wt/src/a.txt'

let profileDir: string
let overlay: RemoteServerDesktopOverlayStore
let handOver: typeof HandOver
let setHostName: ReturnType<typeof vi.fn<(env: string, id: string, name: string) => Promise<void>>>

const typed: PersistedOpenFile = {
  filePath: 'Z:\\trees\\wt\\src\\a.txt',
  relativePath: 'src/a.txt',
  worktreeId: LOCAL_ID,
  language: 'plaintext',
  dirtyDraftContent: 'typed before the move'
}

/** A new run of the app: nothing in memory survives. */
async function launch(): Promise<void> {
  overlay?.dispose()
  vi.resetModules()
  handOver = await import('./wsl-move-staying-hand-over')
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(profileDir, {
    readMovedDrafts: (id) => handOver.readStayingHandOver(profileDir, id)?.release ?? null
  })
  await overlay.ready()
}

async function hostLists(row: Record<string, unknown> = {}, listing = {}): Promise<void> {
  let done: Promise<void> | undefined
  setWslHostWorktreeListingListener((seen) => {
    done = handOver.handOverStayingWorkspaces(
      {
        userDataPath: profileDir,
        profile: {
          getWorkspaceSession: () => ({
            ...getDefaultWorkspaceSession(),
            openFilesByWorktree: { [LOCAL_ID]: [typed] }
          }),
          getWorktreeMetaForHost: (id) =>
            id === LOCAL_ID
              ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the name is read.
                ({ displayName: 'My name', displayNameIsPinned: true } as WorktreeMeta)
              : undefined
        },
        overlay,
        setHostName
      },
      seen
    )
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listener reads only the result.
  const response = {
    ok: true,
    result: {
      repoId: 'app',
      authoritative: true,
      source: 'git',
      worktrees: [
        {
          id: HOST_ID,
          path: '/mnt/z/trees/wt',
          branch: 'refs/heads/feat',
          displayNameMode: 'automatic',
          ...row
        }
      ],
      ...listing
    }
  } as unknown as RuntimeRpcResponse<unknown>
  noteWslHostWorktreeListing(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
    { id: ENV, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } as never },
    'worktree.detectedList',
    response
  )
  await done
}

const textsOnHost = (): unknown =>
  (overlay.getMerged(ENV)?.openFilesWithDrafts?.[HOST_ID] ?? []).map((file) => [
    file.filePath,
    file.dirtyDraftContent,
    ...(file.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
  ])

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'wsl-move-staying-'))
  setHostName = vi.fn(async () => {})
  seedWslMoveCutover(
    profileDir,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      { unmovedWorktreePaths: ['Z:\\trees\\wt'] },
      { repoIds: ['app'] }
    )
  )
  await launch()
})

afterEach(() => {
  setWslHostWorktreeListingListener(null)
  overlay.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it('hands over the name at once and the text to the next start, each only once', async () => {
  await hostLists()
  expect(setHostName.mock.calls).toEqual([[ENV, HOST_ID, 'My name']])
  expect(textsOnHost()).toEqual([])

  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'typed before the move']])

  // Discarded and renamed back on the host since: neither comes back.
  overlay.applyPatch(ENV, 'main', { draftsRemove: [pureClientDraftTabKey(HOST_ID, HOST_FILE)] })
  await hostLists()
  await launch()
  await hostLists()
  expect(textsOnHost()).toEqual([])
  expect(setHostName).toHaveBeenCalledTimes(1)
})

it('leaves everything here until Git itself lists the folder and sees it', async () => {
  await hostLists({ prunable: true })
  await hostLists({}, { authoritative: false, source: 'metadata-fallback' })
  await hostLists({ path: '/mnt/z/trees/other' })
  await launch()
  expect(textsOnHost()).toEqual([])
  expect(setHostName).not.toHaveBeenCalled()
})

it('keeps a name given on the host, and an unsaved text typed there', async () => {
  const onHost = { ...typed, filePath: HOST_FILE, worktreeId: HOST_ID, dirtyDraftContent: 'newer' }
  await hostLists({ displayNameMode: 'fixed' })
  overlay.applyPatch(ENV, 'main', {
    draftsSet: { [pureClientDraftTabKey(HOST_ID, HOST_FILE)]: onHost }
  })
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'newer', 'typed before the move']])
  expect(setHostName).not.toHaveBeenCalled()
})

it('tries the name again after a failed call, without holding back the text', async () => {
  setHostName.mockRejectedValueOnce(new Error('connection lost'))
  await hostLists()
  await hostLists()
  expect(setHostName).toHaveBeenCalledTimes(2)
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'typed before the move']])
})

it('drops a waiting text when the project was taken back before the next start', async () => {
  await hostLists()
  removeCommittedWslMoveCutover(profileDir, 'move-1')
  await launch()
  expect(textsOnHost()).toEqual([])
})
