// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { refreshBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../shared/bot-types'
import type { OrcaAccountServerStatus } from '../../../../../shared/orca-account-server-sign-in'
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
const bot: Bot = { ...localBot, hostId: 'runtime:build-box' }
const email = 'owner@example.test'
const signedIn: OrcaAccountServerStatus = {
  state: 'signed-in',
  email,
  storage: { kind: 'os-keychain' }
}
const signedOut: OrcaAccountServerStatus = { state: 'signed-out', storage: { kind: 'os-keychain' } }

afterEach(() => {
  publishBots([])
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('offers all desktop workspaces using an account read sent after Slack setup starts', async () => {
  publishBots([
    { ...localBot, slack: { appId: 'A1', teamId: 'T1' } },
    { ...localBot, id: 'release', slack: { appId: 'A2', teamId: 'T2' } }
  ])
  vi.stubGlobal('api', {
    orcaProfiles: { authStatus: async () => ({ state: 'connected', cloud: { email } }) }
  })
  const oldRead = Promise.withResolvers<OrcaAccountServerStatus>()
  vi.mocked(callRuntimeRpc).mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce(signedIn)
  const earlier = refreshBotHostOrcaAccount(bot.hostId)
  const step = initialSlackSetupStep(bot, { state: 'not_created' }, undefined, undefined, undefined)
  oldRead.resolve(signedOut)
  await earlier

  expect(await step).toMatchObject({ kind: 'pick', teamIds: ['T1', 'T2'] })
})
