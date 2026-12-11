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

describe('resolveCrossHostSenderBot', () => {
  it('resolves exact botHostId + botId for online and offline paired hosts, desktop->server, and server->server', () => {
    const studioBot = baseInput().bots[1]!
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-pixel' })
        })
      )
    ).toEqual(studioBot)

    // Offline paired host keeps last-verified installationId in snapshot and kept bot list.
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-pixel' }),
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
        })
      )
    ).toEqual(studioBot)

    // Desktop -> paired server (matches OWN_LINEAGE_STORE_KEY -> local).
    const localBot = baseInput().bots[0]!
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          receivingHostId: STUDIO_HOST,
          sender: makeSender({ botHostId: 'install-local', botId: 'bot-local', host: 'My Laptop' })
        })
      )
    ).toEqual(localBot)

    // Server A -> Server B.
    const linuxBot = baseInput().bots[2]!
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          receivingHostId: STUDIO_HOST,
          sender: makeSender({ botHostId: 'install-linux', botId: 'bot-scout', host: 'Linux Box' })
        })
      )
    ).toEqual(linuxBot)
  })

  it('refuses revoked, removed, shared, and receiving hosts, and never falls back to name when botHostId is present', () => {
    // Revoked host (blocked)
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-pixel' }),
          statusByEnvironmentId: new Map([
            [
              'env-studio',
              makeStatus('env-studio', {
                installationId: 'install-studio',
                verification: 'blocked'
              })
            ]
          ])
        })
      )
    ).toBeNull()

    // Removed host
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-pixel' }),
          removedEnvironmentIds: new Set(['env-studio'])
        })
      )
    ).toBeNull()

    // Shared teammate host
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({
            botHostId: 'install-shared',
            botId: 'bot-shared',
            host: 'Teammate'
          }),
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
        })
      )
    ).toBeNull()

    // Receiving host excluded
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          receivingHostId: LOCAL_EXECUTION_HOST_ID,
          sender: makeSender({ botHostId: 'install-local', botId: 'bot-local' })
        })
      )
    ).toBeNull()

    // Deleted botId with matching display name must NEVER fall back to name match.
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-deleted', name: 'Pixel' })
        })
      )
    ).toBeNull()

    // Teammate-flagged sender whose (host, name) collides with an owner's paired bot must return null.
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ name: 'Pixel', host: 'Studio Mac', teammate: true })
        })
      )
    ).toBeNull()

    // Unknown receivingHostId fails closed instead of matching local/paired bots.
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          receivingHostId: null,
          sender: makeSender({ botHostId: 'install-studio', botId: 'bot-pixel' })
        })
      )
    ).toBeNull()
  })

  it('resolves partial structured botId (without botHostId) by unique host name or unique cross-host botId, never by display name', () => {
    const studioBot = baseInput().bots[1]!
    // Matches by verified machineName
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botId: 'bot-pixel', host: 'studio mac' })
        })
      )
    ).toEqual(studioBot)

    // Renamed host falls back to unique botId across eligible hosts
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botId: 'bot-pixel', host: 'Old Studio Name' })
        })
      )
    ).toEqual(studioBot)

    // Duplicate botId across two eligible hosts returns null
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botId: 'dup-id', host: 'Renamed Host' }),
          bots: [makeBot('dup-id', 'Pixel', STUDIO_HOST), makeBot('dup-id', 'Pixel', LINUX_HOST)]
        })
      )
    ).toBeNull()

    // Missing botId never falls back to display name
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botId: 'missing-id', name: 'Pixel', host: 'Studio Mac' })
        })
      )
    ).toBeNull()

    // Path 2 fails closed when sender.host names a revoked host (never falls through to other hosts).
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ botId: 'bot-scout', host: 'Studio Mac' }),
          statusByEnvironmentId: new Map([
            [
              'env-studio',
              makeStatus('env-studio', { machineName: 'Studio Mac', verification: 'blocked' })
            ],
            ['env-linux', makeStatus('env-linux', { machineName: 'Linux Box' })]
          ])
        })
      )
    ).toBeNull()
  })

  it('resolves legacy (host, name) rows only on strict 1-to-1 uniqueness', () => {
    const studioBot = baseInput().bots[1]!
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ name: '  pixel ', host: 'studio mac' })
        })
      )
    ).toEqual(studioBot)

    // Duplicate bot names on the matched host -> null
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ name: 'Pixel', host: 'Studio Mac' }),
          bots: [makeBot('bot-1', 'Pixel', STUDIO_HOST), makeBot('bot-2', 'pixel', STUDIO_HOST)]
        })
      )
    ).toBeNull()

    // Duplicate host names -> null
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          sender: makeSender({ name: 'Pixel', host: 'Studio Mac' }),
          statusByEnvironmentId: new Map([
            ['env-studio', makeStatus('env-studio', { machineName: 'Studio Mac' })],
            ['env-linux', makeStatus('env-linux', { machineName: 'Studio Mac' })]
          ])
        })
      )
    ).toBeNull()

    // Receiving host is excluded even if its name matches
    expect(
      resolveCrossHostSenderBot(
        baseInput({
          receivingHostId: STUDIO_HOST,
          sender: makeSender({ name: 'Pixel', host: 'Studio Mac' })
        })
      )
    ).toBeNull()
  })
})
