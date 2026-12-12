// QA: a relayed WSL host tab played sound but the Mac showed no indicator. The page plays on the
// paired machine that renders it; the WSL host's row can't know, and the machine's frame is
// skipped for that workspace. Only its sound flags are taken.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createWebSessionTabsSnapshotPatch } from '../snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '../snapshots/store-patch'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { resetSessionTabsFrameOwnerLogForTests } from './session-tabs-frame-owner'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const MACHINE = '6847da7c-1d2e-4f50-9a61-0c3b5e7d8f90'
const OTHER_MACHINE = 'b1c2d3e4-0000-4000-8000-000000000000'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:orca-qa-bots1'
})
const REPO = '03866b18-2c4e-4a8b-9f1d-6e5a7b3c2d10'
const WT = `${REPO}::/home/qa/src/projW`
const PAGE = 'wsl-page'

function row(
  sound: { audible?: true; audioMuted?: true } = {}
): RuntimeMobileSessionTabsResult['tabs'][number] {
  return {
    type: 'browser',
    id: PAGE,
    title: PAGE,
    browserWorkspaceId: PAGE,
    browserPageId: PAGE,
    url: 'https://example.com/video',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    isActive: true,
    // The WSL host places the page on the machine, which renders and plays it.
    placement: {
      kind: 'client',
      browserHostClientId: 'machine-host',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    },
    ...sound
  }
}

const frame = (version: number, sound?: { audible?: true; audioMuted?: true }) =>
  makeSnapshot([row(sound)], {
    worktree: WT,
    snapshotVersion: version,
    activeTabType: 'browser',
    activeTabId: PAGE
  })

/** Applies a frame as the client does, then lets the queued sound write land. */
async function receive(environmentId: string, snapshot: RuntimeMobileSessionTabsResult) {
  const decision = decideWebSessionTabsSnapshot(snapshot, environmentId)
  if (decision.apply) {
    applyWebSessionTabsStorePatch(createWebSessionTabsSnapshotPatch(snapshot, environmentId), {
      frames: [{ environmentId, worktreeId: snapshot.worktree, source: snapshot, decision }]
    })
  }
  await Promise.resolve()
  const { browserAudiblePageIds, browserAudioMutedTabIds } = useAppStore.getState()
  return {
    audible: browserAudiblePageIds[PAGE] === true,
    muted: browserAudioMutedTabIds[PAGE] === true
  }
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  resetSessionTabsFrameOwnerLogForTests()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, hostId: toRuntimeExecutionHostId(RELAYED) })]
    }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState({ repos: [], worktreesByRepo: {} })
})

it("shows a relayed WSL host page's sound and mute from the machine that plays it", async () => {
  // The WSL host's row names the page but knows nothing of its sound.
  expect(await receive(RELAYED, frame(1))).toEqual({ audible: false, muted: false })
  expect(useAppStore.getState().browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([PAGE])
  // A mirror keeps the host's page id, so the machine (itself a mirror of its WSL host) publishes
  // the same id the WSL host does, and its sound flags find the page.
  expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[PAGE]).toMatchObject({
    environmentId: RELAYED,
    remotePageId: PAGE
  })

  // The machine plays it, then the Mac's mute (served on the machine's render) comes back.
  expect(await receive(MACHINE, frame(1, { audible: true }))).toEqual({
    audible: true,
    muted: false
  })
  expect(await receive(MACHINE, frame(2, { audible: true, audioMuted: true }))).toEqual({
    audible: true,
    muted: true
  })
  // The host's next row doesn't clear what only the machine knows, and its rows stay the host's.
  expect(await receive(RELAYED, frame(2))).toEqual({ audible: true, muted: true })
  expect(await receive(MACHINE, frame(3))).toEqual({ audible: false, muted: false })
  expect(useAppStore.getState().browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([PAGE])
})

it('takes no sound from a machine that does not relay the WSL host', async () => {
  await receive(RELAYED, frame(1))
  expect(await receive(OTHER_MACHINE, frame(1, { audible: true, audioMuted: true }))).toEqual({
    audible: false,
    muted: false
  })
})
