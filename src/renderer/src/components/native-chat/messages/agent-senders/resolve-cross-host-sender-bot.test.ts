import { describe, expect, it } from 'vitest'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import {
  resolveCrossHostSenderBot,
  type CrossHostBotResolutionInput
} from './resolve-cross-host-sender-bot'

function makeBot(id: string, name: string, hostId: ExecutionHostId, avatar = 'upload:v1'): Bot {
  return stampBotHost(hostId, makeTestBot({ id, name, folderWorkspaceId: `folder:${id}`, avatar }))
}

function makeStatus(
  environmentId: string,
  opts: {
    installationId?: string
    machineName?: string
    verification?: 'verified' | 'unavailable' | 'blocked' | 'checking'
    retired?: true
    sharedHost?: true
  } = {}
): RuntimeEnvironmentStatus {
  const status: NonNullable<RuntimeEnvironmentStatus['status']> = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    machineName: opts.machineName ?? 'Studio Mac',
    ...(opts.installationId ? { hostDescriptor: { installationId: opts.installationId } } : {})
  }
  const verification = opts.verification ?? 'verified'
  return {
    status: verification === 'verified' && !opts.retired ? status : null,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification,
      transport: verification === 'verified' ? 'ready' : 'disconnected',
      ...(opts.retired ? { retired: true } : {}),
      ...(opts.sharedHost ? { sharedHost: true } : {})
    }
  }
}

function makeSender(overrides: Partial<AgentMessageSender> = {}): AgentMessageSender {
  return {
    party: { address: 'bot:pixel on Studio Mac', terminalHandle: null, orcaSessionId: null },
    name: 'Pixel',
    bot: true,
    host: 'Studio Mac',
    ...overrides
  }
}

const STUDIO_HOST = toRuntimeExecutionHostId('env-studio')
const LINUX_HOST = toRuntimeExecutionHostId('env-linux')
const SHARED_HOST = toRuntimeExecutionHostId('env-shared')

function baseInput(
  overrides: Partial<CrossHostBotResolutionInput> = {}
): CrossHostBotResolutionInput {
  return {
    sender: makeSender(),
    receivingHostId: LOCAL_EXECUTION_HOST_ID,
    bots: [
      makeBot('bot-local', 'Pixel', LOCAL_EXECUTION_HOST_ID),
      makeBot('bot-pixel', 'Pixel', STUDIO_HOST, 'upload:v1'),
      makeBot('bot-scout', 'Scout', LINUX_HOST, 'mascot:B1')
    ],
    ownInstallationId: 'install-local',
    statusByEnvironmentId: new Map([
      [
        'env-studio',
        makeStatus('env-studio', { installationId: 'install-studio', machineName: 'Studio Mac' })
      ],
      [
        'env-linux',
        makeStatus('env-linux', { installationId: 'install-linux', machineName: 'Linux Box' })
      ]
    ]),
    removedEnvironmentIds: new Set(),
    sharedEnvironmentIds: new Set(),
    runtimeEnvironments: [
      { id: 'env-studio', name: 'Studio Mac' },
      { id: 'env-linux', name: 'Linux Box' }
    ],
    ...overrides
  }
}

const resolve = (
  sender: Partial<AgentMessageSender>,
  overrides: Partial<CrossHostBotResolutionInput> = {}
) => resolveCrossHostSenderBot(baseInput({ sender: makeSender(sender), ...overrides }))

describe('resolveCrossHostSenderBot', () => {
  it('resolves exact botHostId + botId for online and offline paired hosts, desktop->server, and server->server', () => {
    const [localBot, studioBot, linuxBot] = baseInput().bots
    expect(resolve({ botHostId: 'install-studio', botId: 'bot-pixel' })).toEqual(studioBot)
    // Offline paired host keeps last-verified installationId in snapshot and kept bot list.
    expect(
      resolve(
        { botHostId: 'install-studio', botId: 'bot-pixel' },
        {
          statusByEnvironmentId: new Map([
            [
              'env-studio',
              makeStatus('env-studio', {
                installationId: 'install-studio',
                machineName: 'Studio Mac',
                verification: 'unavailable'
              })
            ]
          ])
        }
      )
    ).toEqual(studioBot)
    // Desktop -> paired server (OWN_LINEAGE_STORE_KEY -> local) and Server A -> Server B.
    expect(
      resolve(
        { botHostId: 'install-local', botId: 'bot-local', host: 'My Laptop' },
        { receivingHostId: STUDIO_HOST }
      )
    ).toEqual(localBot)
    expect(
      resolve(
        { botHostId: 'install-linux', botId: 'bot-scout', host: 'Linux Box' },
        { receivingHostId: STUDIO_HOST }
      )
    ).toEqual(linuxBot)
  })

  it('refuses revoked, removed, shared, teammate, and receiving hosts, and never falls back to name when botHostId is present', () => {
    expect(
      resolve(
        { botHostId: 'install-studio', botId: 'bot-pixel' },
        {
          statusByEnvironmentId: new Map([
            [
              'env-studio',
              makeStatus('env-studio', {
                installationId: 'install-studio',
                verification: 'blocked'
              })
            ]
          ])
        }
      )
    ).toBeNull()
    expect(
      resolve(
        { botHostId: 'install-studio', botId: 'bot-pixel' },
        { removedEnvironmentIds: new Set(['env-studio']) }
      )
    ).toBeNull()
    expect(
      resolve(
        { botHostId: 'install-shared', botId: 'bot-shared', host: 'Teammate' },
        {
          bots: [makeBot('bot-shared', 'Pixel', SHARED_HOST)],
          statusByEnvironmentId: new Map([
            [
              'env-shared',
              makeStatus('env-shared', {
                installationId: 'install-shared',
                machineName: 'Teammate'
              })
            ]
          ]),
          sharedEnvironmentIds: new Set(['env-shared'])
        }
      )
    ).toBeNull()
    expect(
      resolve(
        { botHostId: 'install-local', botId: 'bot-local' },
        { receivingHostId: LOCAL_EXECUTION_HOST_ID }
      )
    ).toBeNull()
    expect(resolve({ botHostId: 'install-studio', botId: 'bot-deleted', name: 'Pixel' })).toBeNull()
    expect(resolve({ name: 'Pixel', host: 'Studio Mac', teammate: true })).toBeNull()
    expect(
      resolve({ botHostId: 'install-studio', botId: 'bot-pixel' }, { receivingHostId: null })
    ).toBeNull()
  })

  it('resolves partial structured botId (without botHostId) by unique host name or unique cross-host botId, never by display name', () => {
    const studioBot = baseInput().bots[1]!
    expect(resolve({ botId: 'bot-pixel', host: 'studio mac' })).toEqual(studioBot)
    expect(resolve({ botId: 'bot-pixel', host: 'Old Studio Name' })).toEqual(studioBot)
    expect(
      resolve(
        { botId: 'dup-id', host: 'Renamed Host' },
        { bots: [makeBot('dup-id', 'Pixel', STUDIO_HOST), makeBot('dup-id', 'Pixel', LINUX_HOST)] }
      )
    ).toBeNull()
    expect(resolve({ botId: 'missing-id', name: 'Pixel', host: 'Studio Mac' })).toBeNull()
    // Path 2 fails closed when sender.host names a revoked host (never falls through to other hosts).
    expect(
      resolve(
        { botId: 'bot-scout', host: 'Studio Mac' },
        {
          statusByEnvironmentId: new Map([
            [
              'env-studio',
              makeStatus('env-studio', { machineName: 'Studio Mac', verification: 'blocked' })
            ],
            ['env-linux', makeStatus('env-linux', { machineName: 'Linux Box' })]
          ])
        }
      )
    ).toBeNull()
  })

  it('resolves legacy (host, name) rows only on strict 1-to-1 uniqueness', () => {
    const studioBot = baseInput().bots[1]!
    expect(resolve({ name: '  pixel ', host: 'studio mac' })).toEqual(studioBot)
    expect(
      resolve(
        { name: 'Pixel', host: 'Studio Mac' },
        { bots: [makeBot('bot-1', 'Pixel', STUDIO_HOST), makeBot('bot-2', 'pixel', STUDIO_HOST)] }
      )
    ).toBeNull()
    expect(
      resolve(
        { name: 'Pixel', host: 'Studio Mac' },
        {
          statusByEnvironmentId: new Map([
            ['env-studio', makeStatus('env-studio', { machineName: 'Studio Mac' })],
            ['env-linux', makeStatus('env-linux', { machineName: 'Studio Mac' })]
          ])
        }
      )
    ).toBeNull()
    expect(
      resolve({ name: 'Pixel', host: 'Studio Mac' }, { receivingHostId: STUDIO_HOST })
    ).toBeNull()
  })
})
