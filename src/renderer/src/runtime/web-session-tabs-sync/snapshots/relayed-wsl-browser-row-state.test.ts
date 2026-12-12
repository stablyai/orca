// A page placed on a client is usually this desktop's own, which reports its own sound state. A
// paired machine's WSL host page is placed on that machine, so the host's row is the only source.
import { beforeEach, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { applyWebSessionTabsSnapshot } from './snapshot-api'
import {
  ENV,
  NOW,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const PAGE = 'page-1'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows-machine',
  hostEnvironmentId: 'wsl:Ubuntu'
})

const audibleClientPlacedRow: RuntimeMobileSessionTabsResult['tabs'][number] = {
  type: 'browser',
  id: PAGE,
  title: 'Video',
  browserWorkspaceId: PAGE,
  browserPageId: PAGE,
  url: 'https://example.com/video',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: true,
  audible: true,
  placement: {
    kind: 'client',
    browserHostClientId: 'some-desktop',
    browserHostGeneration: 1,
    pageHostGeneration: 1
  }
}

beforeEach(() => resetWebSessionTabsSyncTestState())

it("keeps a relayed WSL host page's sound state from its row, and leaves this desktop's own pages to it", () => {
  const audibleAfter = (environmentId: string) =>
    applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot([audibleClientPlacedRow], { activeTabType: 'browser', activeTabId: PAGE }),
      environmentId,
      NOW
    ).browserAudiblePageIds?.[PAGE]

  expect(audibleAfter(RELAYED)).toBe(true)
  expect(audibleAfter(ENV)).toBeUndefined()
})
