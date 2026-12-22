import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import {
  forgetHostInstallation,
  readDirectPairingInstallations,
  recordHostInstallation
} from '../../host-descriptors/direct-pairing-installations'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotRows, type HomeBotRowsInput } from './home-bot-rows'
import type { HomeComputerBots } from './home-bots-query'
import { selectHomeRelayedGroupTargets } from './home-relayed-bot-groups'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate

const bot = phoneBotSchema.parse({
  id: 'b-1',
  name: 'Builder',
  folder: 'builder',
  folderWorkspaceId: 'fw-b-1',
  agent: 'claude',
  paused: false,
  avatar: null,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  google: false
})

const read = (
  pairedHostId: string,
  executionHost: ExecutionHostId,
  runtimeId: string
): HomeComputerBots => ({
  answers: [
    {
      key: hostBotsKey(pairedHostId, executionHost),
      pairedHostId,
      executionHost,
      installationId: 'store',
      runtimeId,
      answer: {
        kind: 'bots',
        bots: [bot],
        hideBotCreated: false,
        view: DEFAULT_BOT_SIDEBAR_VIEW,
        enabled: true,
        takesCreate: true,
        takesTemplates: true,
        waits: {},
        needsYou: {}
      }
    }
  ],
  groupsByKey: {},
  accessRequests: {},
  epoch: 'epoch-1',
  readAt: 1000
})

function listed(relayedRuntimeId: string) {
  const ids = ['direct', 'desk']
  const input: HomeBotRowsInput = {
    hosts: ids.map((id) => ({ id, name: id })),
    hostStates: { direct: 'connected', desk: 'connected' },
    unreachableHosts: new Set(),
    botsByHost: {
      direct: read('direct', LOCAL_EXECUTION_HOST_ID, 'rt-new'),
      desk: read('desk', 'runtime:server', relayedRuntimeId)
    },
    freshHosts: new Set(ids),
    kept: {},
    hydrated: new Set(ids),
    pairings: readDirectPairingInstallations(),
    worktreeInfo: {},
    now: 2000,
    t
  }
  return {
    bots: homeBotRows(input)
      .rows.filter((row) => row.kind === 'bot')
      .map((row) => row.pairedHostId)
      .sort(),
    roomReads: selectHomeRelayedGroupTargets(input).map((target) => target.pairedHostId)
  }
}

afterEach(() => forgetHostInstallation('direct'))

it('lists a restarted server once while a relay still names its old process', () => {
  recordHostInstallation('direct', 'store', 'rt-old')
  recordHostInstallation('direct', 'store', 'rt-new')
  expect(listed('rt-old')).toEqual({ bots: ['direct'], roomReads: [] })
  // A real copy keeps its own process, so it still lists beside the restarted server.
  expect(listed('rt-copy')).toEqual({ bots: ['desk', 'direct'], roomReads: ['desk'] })
})
