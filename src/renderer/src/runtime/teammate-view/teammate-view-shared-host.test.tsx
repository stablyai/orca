// @vitest-environment happy-dom
// A teammate's window on a shared agent opens another teammate's workspace as the owner's window does,
// once the agent's host says it lets one teammate act in another's; an older host offers nothing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import {
  BOTS_SHARE_OWNER_VIEW_CAPABILITY,
  BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { ensureRuntimeEnvironmentCompatible } from '../rpc/compatibility/runtime-compatibility-probe'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import {
  canViewOwner,
  canViewTeammates,
  endTeammateView,
  viewTeammateWorkspace
} from './teammate-view-owner'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'

const HOST = 'shared-ivy'
const HOME = 'folder:f1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only these fields.
const mateCopy = {
  id: 'ivy',
  hostId: `runtime:${HOST}`,
  folderWorkspaceId: 'f1',
  shareViewer: { accountId: 'a1', ownerName: 'Jo', teammates: [] }
} as unknown as Bot
const BO = personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'ivy', accountId: 'a2' })

/** The agent's host answering status.get, with or without the capability. */
async function hostAnswers(capabilities: string[]): Promise<void> {
  const status = {
    runtimeId: 'host-runtime',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    deviceScope: 'runtime',
    capabilities
  }
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      getStatus: vi.fn(async () => ({ ok: true, result: status })),
      call: vi.fn(async () => ({ ok: true, result: status, _meta: { runtimeId: 'host-runtime' } }))
    }
  })
  await ensureRuntimeEnvironmentCompatible(HOST)
}

let stopSharing = (): void => {}
// This account has sharing on, as main says it.
beforeEach(async () => {
  stopSharing = (await offerTeamSharing()).stop
})

afterEach(() => {
  stopSharing()
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

it('offers nothing on a shared agent whose host is older, and opens nothing there', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  await hostAnswers([])

  expect(canViewTeammates(mateCopy)).toBe(false)
  viewTeammateWorkspace(mateCopy, 'a2', 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
})

it('opens another teammate’s workspace on its view, and comes back to their own Home on the agent’s host', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  await hostAnswers([BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY])

  expect(canViewTeammates(mateCopy)).toBe(true)
  viewTeammateWorkspace(mateCopy, 'a2', 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(BO)
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(teammateViewHostId(BO))

  endTeammateView(HOME, 'back')
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(`runtime:${HOST}`)
})

it('comes back to their own Home on the agent’s host when the view has no way back', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'f1', name: 'Ivy', executionHostId: `runtime:${HOST}` })
    ]
  })
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  await hostAnswers([BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY])
  viewTeammateWorkspace(mateCopy, 'a2', 'people-row')
  useAppStore.getState().setTeammateViewReturnTarget(null)

  endTeammateView(HOME, 'list-gone')
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(`runtime:${HOST}`)
})

it('opens the owner’s own workspace only on a host that says it serves that', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  await hostAnswers([BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY])
  expect(canViewOwner(mateCopy)).toBe(false)
  viewTeammateWorkspace(mateCopy, OWNER_VIEW_ACCOUNT, 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)

  clearRuntimeCompatibilityCache()
  await hostAnswers([BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY, BOTS_SHARE_OWNER_VIEW_CAPABILITY])
  expect(canViewOwner(mateCopy)).toBe(true)
  viewTeammateWorkspace(mateCopy, OWNER_VIEW_ACCOUNT, 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(
    personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'ivy', accountId: OWNER_VIEW_ACCOUNT })
  )
})
