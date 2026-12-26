// A workspace that stayed at the move reaches the host only when the host's Git lists its folder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslMoveCutoverPhase } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  noteWslHostWorktreeListing,
  readHostWorktreeListing,
  setWslHostWorktreeListingListener
} from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import type * as Journal from '../cutover-recovery/wsl-move-cutover-journal'
import type * as FollowUp from './wsl-move-staying-follow-up'
import type * as HandOver from './wsl-move-staying-hand-over'

const ENV = 'wsl:Ubuntu'
const LOCAL_ID = 'app::Z:\\trees\\wt'
const HOST_ID = 'app::/mnt/z/trees/wt'
const HOST_FILE = '/mnt/z/trees/wt/src/a.txt'

let profileDir: string
let overlay: RemoteServerDesktopOverlayStore
let handOver: typeof HandOver
let journal: typeof Journal
let following: ReturnType<typeof FollowUp.followStayingWorkspaces>
let savedText: string | undefined
let savedFiles: PersistedOpenFile[] | null
let answered: string[]
/** What the host answers when it is asked again; null when it is not connected. */
let hostAnswer: RuntimeRpcResponse<unknown> | null
let askHost: ReturnType<typeof vi.fn<FollowUp.StayingFollowUpPorts['askHost']>>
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
  following?.stop()
  vi.resetModules()
  handOver = await import('./wsl-move-staying-hand-over')
  journal = await import('../cutover-recovery/wsl-move-cutover-journal')
  const { followStayingWorkspaces } = await import('./wsl-move-staying-follow-up')
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(profileDir, {
    readMovedDrafts: (id) => handOver.readStayingHandOver(profileDir, id)?.release ?? null
  })
  await overlay.ready()
  following = followStayingWorkspaces({ handOver: runHandOver, askHost })
}

const runHandOver: FollowUp.StayingFollowUpPorts['handOver'] = (listing) =>
  handOver.handOverStayingWorkspaces(
    {
      userDataPath: profileDir,
      profile: {
        getWorkspaceSession: () => ({
          ...getDefaultWorkspaceSession(),
          openFilesByWorktree: {
            [LOCAL_ID]: savedFiles ?? [{ ...typed, dirtyDraftContent: savedText }]
          }
        }),
        getSettings: () => ({ wslMoveKeptEditsAnswered: answered }),
        getWorktreeMetaForHost: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the name is read.
          ({ displayName: 'My name', displayNameIsPinned: true }) as WorktreeMeta
      },
      overlay,
      setHostName,
      sendTabs: async () => ({ state: 'imported', notTaken: [] }),
      noteStayedWorkspace: () => {}
    },
    listing
  )

const answer = (row: Record<string, unknown> = {}, listing = {}): RuntimeRpcResponse<unknown> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listener reads only the result.
  ({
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
  }) as unknown as RuntimeRpcResponse<unknown>

/** A window lists the project on the host. */
async function hostLists(
  row: Record<string, unknown> = {},
  listing = {},
  environmentId = ENV
): Promise<void> {
  let done: Promise<void> | undefined
  setWslHostWorktreeListingListener((seen) => {
    done = following.onListing(seen)
  })
  noteWslHostWorktreeListing(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
    { id: environmentId, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } as never },
    'worktree.detectedList',
    answer(row, listing)
  )
  await done
}

function seedMove(phase: WslMoveCutoverPhase, unmoved = ['Z:\\trees\\wt']): void {
  seedWslMoveCutover(
    profileDir,
    wslMoveCutoverFixture('move-1', phase, { unmovedWorktreePaths: unmoved }, { repoIds: ['app'] })
  )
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
  savedText = typed.dirtyDraftContent
  savedFiles = null
  answered = []
  hostAnswer = null
  askHost = vi.fn(async (environmentId) =>
    hostAnswer ? readHostWorktreeListing(environmentId, hostAnswer) : null
  )
  seedMove('retained')
  await launch()
})

afterEach(() => {
  vi.useRealTimers()
  following.stop()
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
  await hostLists({}, { authoritative: false })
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
  journal.removeCommittedWslMoveCutover(profileDir, 'move-1')
  await launch()
  expect(textsOnHost()).toEqual([])
})

it('hands over in the same session when the drive comes back after a move with Orca open', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await hostLists({ prunable: true })
  // The drive is back, but the host still answers from its scan of a moment ago.
  await hostLists({ prunable: true })
  hostAnswer = answer()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(askHost.mock.calls).toEqual([[ENV, 'app']])
  expect(setHostName.mock.calls).toEqual([[ENV, HOST_ID, 'My name']])
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'typed before the move']])
})

it('asks an unchanged host only once per listing of a window', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  hostAnswer = answer({ prunable: true })
  await hostLists({ prunable: true })
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(askHost).toHaveBeenCalledTimes(1)
})

it('uses a listing from before the move was finished as soon as it is', async () => {
  rmSync(journal.wslMoveJournalDirectory(profileDir), { recursive: true, force: true })
  seedMove('client-rewritten')
  await launch()
  await hostLists()
  expect(setHostName).not.toHaveBeenCalled()

  const [move] = journal.listWslMoveCutovers(profileDir)
  journal.writeWslMoveCutover(profileDir, { ...move, phase: 'retained' })
  await vi.waitFor(() => expect(setHostName.mock.calls).toEqual([[ENV, HOST_ID, 'My name']]))
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'typed before the move']])
})

it('hands over a text the window saved only after the first listing', async () => {
  savedText = undefined
  await hostLists()
  savedText = 'saved late'
  await hostLists()
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'saved late']])
})

it("ignores another host's listing", async () => {
  await hostLists({}, {}, 'wsl:Debian')
  await launch()
  expect(overlay.getMerged('wsl:Debian')).toBeNull()
  expect(setHostName).not.toHaveBeenCalled()
})

it('follows only the newest move of the project', async () => {
  seedWslMoveCutover(
    profileDir,
    wslMoveCutoverFixture(
      'move-0-later',
      'retained',
      { supersedesMigrationId: 'move-1', startedAt: '2026-10-14T00:00:00.000Z' },
      { repoIds: ['app'] }
    )
  )
  await launch()
  await hostLists()
  await launch()
  expect(textsOnHost()).toEqual([])
  expect(setHostName).not.toHaveBeenCalled()
})

it('matches a folder on a Windows drive whatever its letter case', async () => {
  await hostLists({ path: '/mnt/z/Trees/WT' })
  expect(setHostName).toHaveBeenCalledTimes(1)
})

it('keeps folders apart that differ only in case inside the distro', async () => {
  rmSync(journal.wslMoveJournalDirectory(profileDir), { recursive: true, force: true })
  seedMove('retained', ['\\\\wsl.localhost\\Ubuntu\\srv\\WT'])
  await launch()
  await hostLists({ path: '/srv/wt' })
  await launch()
  expect(textsOnHost()).toEqual([])
  expect(setHostName).not.toHaveBeenCalled()
})

it('leaves out a text the user already opened from the kept edits, then offers neither again', async () => {
  const { listWslMoveKeptEdits } = await import('./wsl-move-kept-edits')
  const other = { ...typed, filePath: 'Z:\\trees\\wt\\b.txt', relativePath: 'b.txt' }
  savedFiles = [typed, { ...other, dirtyDraftContent: 'other' }]
  const kept = () =>
    listWslMoveKeptEdits(
      {
        getWorkspaceSession: () => ({
          ...getDefaultWorkspaceSession(),
          openFilesByWorktree: { [LOCAL_ID]: savedFiles ?? [] }
        })
      },
      profileDir,
      () => true,
      (move, owner) => handOver.hasStayingTextGoneOver(overlay.handedOverMoves(ENV), move, owner)
    )
  answered = kept().flatMap(({ id, file }) => (file.relativePath === 'b.txt' ? [id] : []))
  expect(kept()).toHaveLength(2)

  await hostLists()
  expect(kept()).toEqual([])
  await launch()
  expect(textsOnHost()).toEqual([[HOST_FILE, 'typed before the move']])
  expect(kept()).toEqual([])
})
