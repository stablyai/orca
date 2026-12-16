// @vitest-environment happy-dom
// The owner's window on another computer of his, paired to the host running his agent, opens a
// teammate's workspace once that host says it serves those views, naming the host to main before
// the view's first call; an older host offers nothing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../shared/bot-types'
import {
  BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY,
  BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { ensureRuntimeEnvironmentCompatible } from '../rpc/compatibility/runtime-compatibility-probe'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { canViewTeammates, viewTeammateWorkspace } from './teammate-view-owner'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'

const DESK = 'desk'
const HOME = 'folder:f1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only these fields.
const ivy = { id: 'ivy', hostId: `runtime:${DESK}`, folderWorkspaceId: 'f1' } as unknown as Bot
const MAYA = personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'ivy', accountId: 'acct-maya' })

/** Every call main gets, in order: the view's binding, then each call and its environment. */
let heard: string[] = []

/** The desk answering status.get, with or without the capability. */
async function deskAnswers(capabilities: string[]): Promise<void> {
  const status = {
    runtimeId: 'desk-runtime',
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
      bindTeammateView: vi.fn(async (args: { view: string; environmentId: string }) => {
        heard.push(`bind ${args.view} ${args.environmentId}`)
      }),
      getStatus: vi.fn(async (args: { selector: string }) => {
        heard.push(`status ${args.selector}`)
        return { ok: true, result: status }
      }),
      call: vi.fn(async (args: { selector: string; method: string }) => {
        heard.push(`${args.method} ${args.selector}`)
        return { ok: true, result: status, _meta: { runtimeId: 'desk-runtime' } }
      })
    }
  })
  await ensureRuntimeEnvironmentCompatible(DESK)
  heard = []
}

let stopSharing = (): void => {}
beforeEach(async () => {
  stopSharing = (await offerTeamSharing()).stop
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${DESK}`)
})

afterEach(() => {
  stopSharing()
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

it('offers nothing on the owner’s agent whose paired host is older, and opens nothing there', async () => {
  await deskAnswers([BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY])

  expect(canViewTeammates(ivy)).toBe(false)
  viewTeammateWorkspace(ivy, 'acct-maya', 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
  expect(heard).toEqual([])
})

it('opens a teammate’s workspace of the owner’s agent on his paired host, naming that host first', async () => {
  await deskAnswers([BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY])

  expect(canViewTeammates(ivy)).toBe(true)
  viewTeammateWorkspace(ivy, 'acct-maya', 'people-row')
  expect(useAppStore.getState().activeWorktreeId).toBe(MAYA)
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(teammateViewHostId(MAYA))
  await vi.waitFor(() => expect(heard.length).toBeGreaterThan(1))
  expect(heard[0]).toBe(`bind ${MAYA} ${DESK}`)
  expect(heard[1]).toMatch(new RegExp(`^\\S+ ${teammateViewOwner(MAYA)}$`))
})
