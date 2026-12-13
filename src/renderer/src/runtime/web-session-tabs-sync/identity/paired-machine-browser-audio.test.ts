// QA: a relayed WSL host tab played sound but the Mac showed no indicator. The page plays on the
// paired machine that renders it; the WSL host's row can't know, and the machine sends a desktop
// none of its WSL host's rows. Only the sound it sends beside them is taken.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { BrowserLoadError } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { projectSessionTabFileHosts } from '../../../../../shared/remote-runtime/session-graph/session-tab-file-host-projection'
import { buildMobileSessionTabSnapshots } from '../../sync-runtime-graph/mobile-session-snapshots'
import { createWebSessionTabsSnapshotPatch } from '../snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '../snapshots/store-patch'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { resetSessionTabsFrameOwnerLogForTests } from './session-tabs-frame-owner'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const MACHINE = '6847da7c-1d2e-4f50-9a61-0c3b5e7d8f90'
const OTHER_MACHINE = 'b1c2d3e4-0000-4000-8000-000000000000'
const WSL_HOST = 'wsl:orca-qa-bots1'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: WSL_HOST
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

const hostFrame = (version: number) =>
  makeSnapshot([row()], {
    worktree: WT,
    snapshotVersion: version,
    activeTabType: 'browser',
    activeTabId: PAGE
  })

function apply(environmentId: string, snapshot: RuntimeMobileSessionTabsResult): void {
  const decision = decideWebSessionTabsSnapshot(snapshot, environmentId)
  if (decision.apply) {
    applyWebSessionTabsStorePatch(createWebSessionTabsSnapshotPatch(snapshot, environmentId), {
      frames: [{ environmentId, worktreeId: snapshot.worktree, source: snapshot, decision }]
    })
  }
}

function freshStore(): void {
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
}

/** Each desktop starts from a fresh store: the machine's, then the Mac's. */
function resetStore(hostEnvironmentId: string): void {
  resetWebSessionTabsSyncTestState()
  freshStore()
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WT, repoId: REPO, hostId: toRuntimeExecutionHostId(hostEnvironmentId) })
      ]
    }
  })
}

/** What the machine sends the Mac: its window mirrors its WSL host's frame, its main plays the page
 *  and tells the window, its window publishes, and its main serves that to a desktop client. */
function machineFrame(
  version: number,
  sound: { audible?: true; audioMuted?: true },
  loadError: BrowserLoadError | null = null
): RuntimeMobileSessionTabsResult {
  resetStore(WSL_HOST)
  apply(WSL_HOST, hostFrame(1))
  useAppStore.setState({
    browserAudiblePageIds: sound.audible ? { [PAGE]: true } : {},
    browserAudioMutedTabIds: sound.audioMuted ? { [PAGE]: true } : {}
  })
  // The machine's guest failed to load the page.
  useAppStore.getState().updateBrowserPageState(PAGE, { loadError })
  const published = buildMobileSessionTabSnapshots(useAppStore.getState(), false).find(
    (snapshot) => snapshot.worktree === WT
  )
  if (!published) {
    throw new Error('the machine published nothing for the workspace')
  }
  const { browserPageInventory: _inventory, tabs, ...result } = published
  const browserRows = tabs.filter((tab) => tab.type === 'browser')
  // The window publishes the WSL host's page, sound and all; the desktop client gets none of it.
  expect(browserRows).toMatchObject([{ browserPageId: PAGE, hostRuntimeEnvironmentId: WSL_HOST }])
  return projectSessionTabFileHosts(
    { ...result, snapshotVersion: version, tabs: browserRows },
    'runtime'
  )
}

/** Applies a frame on the Mac, then lets the queued sound write land. */
async function receive(environmentId: string, snapshot: RuntimeMobileSessionTabsResult) {
  apply(environmentId, snapshot)
  await Promise.resolve()
  const { browserAudiblePageIds, browserAudioMutedTabIds } = useAppStore.getState()
  return {
    audible: browserAudiblePageIds[PAGE] === true,
    muted: browserAudioMutedTabIds[PAGE] === true
  }
}

beforeEach(() => {
  resetSessionTabsFrameOwnerLogForTests()
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  freshStore()
})

it("shows a relayed WSL host page's sound and mute from the machine that plays it", async () => {
  const playing = machineFrame(1, { audible: true })
  const muted = machineFrame(2, { audible: true, audioMuted: true })
  const silent = machineFrame(3, {})
  // The machine sends the Mac none of its WSL host's rows, only their sound, under the same page id.
  expect(playing.tabs).toEqual([])
  expect(playing.hostedBrowserSound).toEqual({ [PAGE]: { audible: true } })
  expect(silent.hostedBrowserSound).toBeUndefined()

  resetStore(RELAYED)
  // The WSL host's row names the page but knows nothing of its sound.
  expect(await receive(RELAYED, hostFrame(1))).toEqual({ audible: false, muted: false })
  expect(useAppStore.getState().browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([PAGE])
  expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[PAGE]).toMatchObject({
    environmentId: RELAYED,
    remotePageId: PAGE
  })

  expect(await receive(MACHINE, playing)).toEqual({ audible: true, muted: false })
  // The Mac's mute (served on the machine's render) comes back.
  expect(await receive(MACHINE, muted)).toEqual({ audible: true, muted: true })
  // The host's next row doesn't clear what only the machine knows, and its rows stay the host's.
  expect(await receive(RELAYED, hostFrame(2))).toEqual({ audible: true, muted: true })
  expect(await receive(MACHINE, silent)).toEqual({ audible: false, muted: false })
  expect(useAppStore.getState().browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([PAGE])
})

it('takes no sound from a machine that does not relay the WSL host', async () => {
  const frame = machineFrame(1, { audible: true, audioMuted: true })
  expect(frame.hostedBrowserSound).toEqual({ [PAGE]: { audible: true, audioMuted: true } })
  resetStore(RELAYED)
  await receive(RELAYED, hostFrame(1))
  expect(await receive(OTHER_MACHINE, frame)).toEqual({ audible: false, muted: false })
})

// QA: a relayed WSL host page that failed to load showed a blank page on the Mac, not the error page.
it("shows a relayed WSL host page's load error from the machine that loads it", async () => {
  const failure = {
    code: -105,
    description: 'ERR_NAME_NOT_RESOLVED',
    validatedUrl: 'https://nowhere.invalid/'
  }
  const failed = machineFrame(1, {}, failure)
  const loaded = machineFrame(2, {})
  expect(failed.tabs).toEqual([])
  expect(failed.hostedBrowserLoadErrors).toEqual({ [PAGE]: failure })
  expect(loaded.hostedBrowserLoadErrors).toBeUndefined()
  const pageLoadError = () => useAppStore.getState().browserPagesByWorkspace[PAGE]?.[0]?.loadError

  resetStore(RELAYED)
  await receive(RELAYED, hostFrame(1))
  expect(pageLoadError()).toBeNull()
  // Another machine's frame is not this host's.
  await receive(OTHER_MACHINE, failed)
  expect(pageLoadError()).toBeNull()
  await receive(MACHINE, failed)
  expect(pageLoadError()).toEqual(failure)
  // The host's next row doesn't clear what only the machine knows.
  await receive(RELAYED, hostFrame(2))
  expect(pageLoadError()).toEqual(failure)
  await receive(MACHINE, loaded)
  expect(pageLoadError()).toBeNull()
})
