import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearBrowserPageDrives,
  takeBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import { runWithActiveRpcCaller } from '../../rpc/callers/active-call'
import { DESKTOP_RPC_CALLER, type RpcCallerIdentity } from '../../rpc/callers/rpc-caller-identity'
import { RuntimeBrowserProfiles } from './browser-profiles'
import { setRendererTabProfile } from './browser-tab-renderer-profile'

const { requests } = vi.hoisted(() => ({ requests: new Array<unknown>() }))

vi.mock('../../construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({
    // The renderer remounts the page: its new guest registers and takes the page's mark.
    requestRenderer: async (_windowId: number, request: { payload: { browserPageId: string } }) => {
      requests.push(takeBrowserPageDrive(request.payload.browserPageId))
      return { requestId: 'r1' }
    }
  })
}))
vi.mock('../../../ipc/browser/browser-tab-registration-wait', () => ({
  waitForTabRegistration: async () => {}
}))
vi.mock('../../../browser/sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    getProfile: (id: string) => ({
      id,
      label: 'Work',
      partition: `persist:${id}`,
      scope: 'isolated'
    })
  }
}))
vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: { getSessionProfileIdForTab: () => 'default' }
}))

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
const PROFILE = { id: 'work', partition: 'persist:work' }

afterEach(() => {
  requests.length = 0
  clearBrowserPageDrives()
})

describe('switching a renderer tab’s profile reloads its page in a new guest', () => {
  it('starts that guest marked for a paired device, and unmarked for the desktop', async () => {
    await setRendererTabProfile(1, 'page-paired', PROFILE, PAIRED_PERSON)
    await setRendererTabProfile(1, 'page-desktop', PROFILE, DESKTOP_RPC_CALLER)
    await setRendererTabProfile(1, 'page-local', PROFILE, undefined)
    expect(requests).toEqual([MARKED, null, null])
  })

  it('names the RPC caller of `tab profile set`, read as it arrives', async () => {
    const targets = {
      resolveBrowserCommandTarget: async (params: { page?: string }) => ({
        worktreeId: 'wt-1',
        browserPageId: params.page ?? 'page-1'
      }),
      requireAgentBrowserBridge: () => {
        throw new Error('unused')
      }
    }
    const profiles = new RuntimeBrowserProfiles(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a desktop host with no offscreen pages; the switch reads only these.
      { getAuthoritativeWindowId: () => 1, getOffscreenBrowserBackend: () => null } as never,
      targets,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no page here is client hosted.
      { resolveClientHostedBrowserPage: async () => null } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch creates, swaps and closes no tab here.
      {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      {} as never
    )
    await runWithActiveRpcCaller(PAIRED_PERSON, () =>
      profiles.browserTabSetProfile({ profileId: 'work', page: 'page-1' })
    )
    // Another page: a page keeps its mark for each guest it gets until the desktop user's input.
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      profiles.browserTabSetProfile({ profileId: 'work', page: 'page-2' })
    )
    expect(requests).toEqual([MARKED, null])
  })
})
