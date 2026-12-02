// @vitest-environment happy-dom
// A teammate's window on a shared agent: Files opens on the agent's Home, read from the agent's host,
// in their own workspace there and on their view of the owner's.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { readFileExplorerDirectory } from '@/components/right-sidebar/file-explorer/tree/file-explorer-directory-listing'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'

const HOST = 'shared-ivy'
const HOME = 'folder:f1'
const HOME_PATH = '/Users/owner/.orca/bots/ivy'
const OWNERS = personWorkspaceKey({
  folderWorkspaceId: 'f1',
  botId: 'ivy',
  accountId: OWNER_VIEW_ACCOUNT
})

const STATUS = {
  runtimeId: 'host-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  deviceScope: 'runtime',
  capabilities: []
}

type Sent = { selector: string; method: string; params?: unknown }
let sent: Sent[] = []
let stopSharing = (): void => {}

beforeEach(async () => {
  stopSharing = (
    await offerTeamSharing({
      sharing: true,
      hosts: [
        {
          environmentId: HOST,
          shareId: 'share-1',
          botId: 'ivy',
          botName: 'Ivy',
          ownerName: 'Jo',
          link: 'live',
          holds: false,
          held: []
        }
      ]
    })
  ).stop
  sent = []
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      getStatus: vi.fn(async () => ({ id: 's', ok: true, result: STATUS })),
      call: vi.fn(async (args: Sent) => {
        sent.push(args)
        const result =
          args.method === 'files.readDir'
            ? [{ name: 'SOUL.md', isDirectory: false, isSymlink: false }]
            : args.method === 'status.get'
              ? STATUS
              : {}
        return { id: 'r', ok: true, result, _meta: { runtimeId: 'host-runtime' } }
      })
    }
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
  // The agent's Home as its host lists it to this window.
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'f1',
        name: 'Ivy',
        folderPath: HOME_PATH,
        executionHostId: `runtime:${HOST}`
      })
    ]
  })
})

afterEach(() => {
  stopSharing()
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

/** What Files shows for the active workspace: its root, and the names read there. */
async function filesTab(): Promise<{ root: string | null; names: string[] }> {
  const state = useAppStore.getState()
  const root =
    state.getKnownWorktreeById(
      state.activeWorktreeId!,
      state.activeWorkspaceExecutionHostId ?? undefined
    )?.path ?? null
  if (!root) {
    return { root, names: [] }
  }
  const listing = await readFileExplorerDirectory(state.activeWorktreeId, root, root)
  return { root, names: listing.entries.map((entry) => entry.name) }
}

it('lists the agent’s Home in the teammate’s own workspace, read from the agent’s host', async () => {
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  expect(await filesTab()).toEqual({ root: HOME_PATH, names: ['SOUL.md'] })
  expect(sent.filter((call) => call.method === 'files.readDir')).toMatchObject([{ selector: HOST }])
})

it('lists the agent’s Home on the teammate’s view of the owner’s workspace', async () => {
  useAppStore.getState().setActiveWorktree(OWNERS, teammateViewHostId(OWNERS), {
    skipActivationSpawn: true
  })
  expect(await filesTab()).toEqual({ root: HOME_PATH, names: ['SOUL.md'] })
  expect(sent.filter((call) => call.method === 'files.readDir')).toMatchObject([
    { selector: `teammate-view:${OWNERS}` }
  ])
})
