// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { refreshBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { OrcaAccountServerStatus } from '../../../../../shared/orca-account-server-sign-in'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import { initialSlackSetupStep } from './slack-setup-step'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const localBot: Bot = {
  id: 'scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'release',
  folderWorkspaceId: 'fw-release',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const bot = stampBotHost('runtime:build-box', localBot)
const email = 'owner@example.test'
const signedIn: OrcaAccountServerStatus = {
  state: 'signed-in',
  userId: 'owner',
  email,
  storage: { kind: 'os-keychain' }
}
const signedOut: OrcaAccountServerStatus = { state: 'signed-out', storage: { kind: 'os-keychain' } }
const desktopAuth: OrcaProfileAuthStatus = {
  state: 'connected',
  configured: true,
  activeProfileId: 'local',
  persistence: 'encrypted',
  cloud: { cloudProfileId: 'profile', userId: 'owner', email, linkedAt: 1 }
}

afterEach(() => {
  publishBots([])
  useAppStore.setState({ orcaProfileAuthStatus: null })
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('asks before using the one workspace another bot is in, unless setup named it', async () => {
  publishBots([localBot, { ...localBot, id: 'other', slack: { appId: 'A1', teamId: 'T1' } }])
  const notCreated = { state: 'not_created' } as const

  expect(
    await initialSlackSetupStep(localBot, notCreated, undefined, undefined, undefined)
  ).toEqual({ kind: 'pick', teamIds: ['T1'] })
  expect(await initialSlackSetupStep(localBot, notCreated, 'T1', undefined, undefined)).toEqual({
    kind: 'prepare',
    teamId: 'T1',
    update: false
  })
})

it('offers all desktop workspaces using an account read sent after Slack setup starts', async () => {
  publishBots([
    { ...localBot, slack: { appId: 'A1', teamId: 'T1' } },
    { ...localBot, id: 'release', slack: { appId: 'A2', teamId: 'T2' } }
  ])
  useAppStore.setState({ orcaProfileAuthStatus: desktopAuth })
  vi.stubGlobal('api', {
    orcaProfiles: { authStatus: async () => desktopAuth }
  })
  const oldRead = Promise.withResolvers<OrcaAccountServerStatus>()
  vi.mocked(callRuntimeRpc).mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce(signedIn)
  const earlier = refreshBotHostOrcaAccount(bot.hostId)
  const step = initialSlackSetupStep(bot, { state: 'not_created' }, undefined, undefined, undefined)
  oldRead.resolve(signedOut)
  await earlier

  expect(await step).toMatchObject({
    kind: 'pick',
    teamIds: ['T1', 'T2'],
    sharedAccountId: 'owner'
  })

  const newRead = Promise.withResolvers<OrcaAccountServerStatus>()
  vi.mocked(callRuntimeRpc).mockReturnValueOnce(newRead.promise)
  const retry = initialSlackSetupStep(
    bot,
    { state: 'not_created' },
    undefined,
    undefined,
    undefined
  )
  await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(3))
  useAppStore.setState({
    orcaProfileAuthStatus: { ...desktopAuth, state: 'local', cloud: undefined }
  })
  newRead.resolve(signedIn)

  expect(await retry).toMatchObject({ kind: 'token' })

  useAppStore.setState({ orcaProfileAuthStatus: desktopAuth })
  vi.mocked(callRuntimeRpc).mockResolvedValueOnce({ ...signedIn, userId: undefined })
  expect(
    await initialSlackSetupStep(bot, { state: 'not_created' }, undefined, undefined, undefined)
  ).toMatchObject({ kind: 'token' })
})

it.each(['local auth', 'pending host read'] as const)(
  'starts no account read after setup closes during %s',
  async (closeDuring) => {
    publishBots([{ ...localBot, slack: { appId: 'A1', teamId: 'T1' } }])
    useAppStore.setState({ orcaProfileAuthStatus: desktopAuth })
    const own = Promise.withResolvers<OrcaProfileAuthStatus>()
    const old = Promise.withResolvers<OrcaAccountServerStatus>()
    const rpc = vi.mocked(callRuntimeRpc).mockReturnValue(old.promise)
    vi.stubGlobal('api', { orcaProfiles: { authStatus: () => own.promise } })
    const earlier =
      closeDuring === 'pending host read' ? refreshBotHostOrcaAccount(bot.hostId) : null
    const setup = new AbortController()
    const step = initialSlackSetupStep(
      bot,
      { state: 'not_created' },
      undefined,
      undefined,
      undefined,
      setup.signal
    )
    if (earlier) {
      own.resolve(desktopAuth)
      await own.promise
    }
    setup.abort()
    own.resolve(desktopAuth)
    old.resolve(signedIn)
    await earlier

    expect(await step).toMatchObject({ kind: 'token' })
    expect(rpc).toHaveBeenCalledTimes(earlier ? 1 : 0)
  }
)

it('does not pin Connect Slack to a removed old team when cloud still has a stale created app', async () => {
  const staleCloud = { state: 'created' as const, teamId: 'T-OLD', appId: 'A-OLD' }
  expect(
    await initialSlackSetupStep(localBot, staleCloud, undefined, undefined, undefined)
  ).toEqual({ kind: 'token', reconnect: false, error: null })

  // Another bot on this computer is in an active workspace: offer that instead of the removed one.
  publishBots([{ ...localBot, id: 'other', slack: { appId: 'A-NEW', teamId: 'T-NEW' } }])
  expect(
    await initialSlackSetupStep(localBot, staleCloud, undefined, undefined, undefined)
  ).toEqual({ kind: 'pick', teamIds: ['T-NEW'] })

  // Naming the workspace explicitly (e.g. Finish setup on its card) still resumes that workspace.
  expect(
    await initialSlackSetupStep(localBot, staleCloud, 'T-OLD', undefined, undefined)
  ).toMatchObject({ kind: 'prepare', teamId: 'T-OLD', update: false })
})
