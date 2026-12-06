// On the phone's Home list, when a Mac both relays a paired server and exposes an email share for
// the same host and agent, show one row: the direct share (which keeps working while the Mac sleeps).
import nacl from 'tweetnacl'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const appStorage = new Map<string, string>()
const keychain = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => appStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => void appStorage.set(key, value)
  }
}))
vi.mock('../../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async (key: string) => keychain.get(key) ?? null,
  writePairingKeychainItem: async (key: string, value: string) => void keychain.set(key, value),
  deletePairingKeychainItem: async (key: string) => void keychain.delete(key)
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import {
  SHARED_BOTS_PHONE_LIST_METHOD,
  SHARED_BOTS_PHONE_PROVISION_METHOD,
  SharedBotsPhoneProvisionParams,
  type SharedBotPhoneShare
} from '../../../../src/shared/bots/bot-share-phone'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import { sealBotTeamShareOffer } from '../../../../src/shared/bots/bot-team-share-seal'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { readBotComputerAnswers } from '../../bots/bot-link-host-reads'
import { phoneBotSchema, type PhoneBot } from '../../bots/host-bots-operations'
import { PhoneSharedAgents } from '../../bots/shared-agents/phone-shared-agents'
import { MOBILE_PAIRED_E2EE_PRIMITIVES as PRIMITIVES } from '../../transport/encryption/mobile-paired-e2ee-primitives'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Translate } from '../../i18n/mobile-i18n'
import { foldComputerRead } from './home-computer-record'
import { homeBotRows } from './home-bot-rows'
import { mergeHomeBotRows } from './use-home-bots'
import { homeSharedAgentRow } from './use-home-shared-agent-rows'

const PAIRED_HOST = nacl.box.keyPair()
const PAIRED_HOST_KEY = PRIMITIVES.encodeBase64(PAIRED_HOST.publicKey)
const PAIRED_HOST_KEY_URLSAFE = PAIRED_HOST_KEY.replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')
const OTHER_HOST = nacl.box.keyPair()
const OTHER_HOST_KEY = PRIMITIVES.encodeBase64(OTHER_HOST.publicKey)

const FIXED_NOW = 1_700_000_000_000
const FIXED_EXPIRES_AT = 4_102_444_800_000
const t: Translate = (_key, fallback, values) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(values?.[name] ?? ''))

function makeRelayClient(state: {
  relayHosts: () => unknown[]
  relayedAgents: () => unknown[]
  phoneShares: () => SharedBotPhoneShare[]
}): RpcClient {
  const sendRequest = async (
    method: string,
    params?: unknown,
    options?: { envelope?: { executionHost?: string } }
  ) => {
    if (method === 'status.get') {
      return {
        id: 'status',
        ok: true as const,
        result: {
          runtimeId: 'rt-mac-1',
          hostDescriptor: { installationId: 'install-mac-1' },
          capabilities: [
            BOTS_MOBILE_RUNTIME_CAPABILITY,
            MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
            DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY
          ]
        }
      }
    }
    if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
      return { id: 'relay-hosts', ok: true as const, result: { hosts: state.relayHosts() } }
    }
    if (method === 'bots.list') {
      const target = options?.envelope?.executionHost
      const bots = target === 'runtime:env-paired-h' ? state.relayedAgents() : []
      return {
        id: 'bots',
        ok: true as const,
        result: {
          botsEnabled: true,
          bots,
          hideBotCreatedWorkspaces: false,
          needsYou: target === 'runtime:env-paired-h' ? { 'agent-release': 2 } : {}
        }
      }
    }
    if (method === SHARED_BOTS_PHONE_LIST_METHOD) {
      return {
        id: 'phone-list',
        ok: true as const,
        result: { shares: state.phoneShares(), requests: [] }
      }
    }
    if (method === SHARED_BOTS_PHONE_PROVISION_METHOD) {
      const ask = SharedBotsPhoneProvisionParams.parse(params)
      const share = state.phoneShares().find((candidate) => candidate.shareId === ask.shareId)
      if (!share?.hostKey) {
        return { id: 'prov', ok: false as const, error: { code: 'err', message: 'unknown' } }
      }
      const sealedOffer = sealBotTeamShareOffer(PRIMITIVES, {
        sealKey: ask.sealKey,
        offer: {
          v: 1,
          relay: {
            v: 1,
            directorUrl: 'https://director.example',
            cellUrl: 'https://cell.example',
            assignmentEpoch: 1,
            relayHostId: 'AbCdEf0123_-xyZ9',
            inviteToken: 'i'.repeat(43),
            e2eeFraming: 2,
            inviteExpiresAt: FIXED_EXPIRES_AT
          },
          hostPublicKeyB64: share.hostKey,
          deviceId: `phone-dev-${share.shareId}`,
          botId: share.botId
        }
      })
      return {
        id: 'prov',
        ok: true as const,
        result: {
          v: 1,
          ...share,
          connectorOrigin: 'https://cloud.example',
          hostKey: share.hostKey,
          sealedOffer
        }
      }
    }
    return { id: 'other', ok: true as const, result: {} }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only these RpcClient methods.
  return {
    sendRequest,
    subscribe: () => () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => FIXED_NOW,
    getGeneration: () => 1,
    carriesRpcEnvelope: () => true,
    onStateChange: () => () => {},
    notifyForeground: () => {}
  } as unknown as RpcClient
}

beforeEach(() => {
  appStorage.clear()
  keychain.clear()
})

function makeAgent(id: string, name: string, folderWorkspaceId: string): PhoneBot {
  return phoneBotSchema.parse({
    id,
    name,
    folder: id,
    folderWorkspaceId,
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
}

describe('phone Home merge prefers direct share over Mac-relayed duplicate', () => {
  it('shows 1 share row while paired, keeps working when Mac goes offline, leaves unrelated shares and unshared agents intact, and does not change when pairing is removed', async () => {
    let relayHosts = [
      {
        hostId: 'runtime:env-paired-h' as const,
        label: 'Team Server',
        health: 'available' as const,
        relay: 'ready' as const,
        installationId: 'install-server-h',
        hostKey: PAIRED_HOST_KEY_URLSAFE
      }
    ]
    const relayedAgents = [
      makeAgent('agent-release', 'Release Manager', 'fw-release'),
      makeAgent('agent-ops', 'Ops Helper', 'fw-ops')
    ]
    const phoneShares: SharedBotPhoneShare[] = [
      {
        shareId: 'share-paired',
        botId: 'agent-release',
        botName: 'Release Manager',
        ownerName: 'Owner Alpha',
        environmentId: 'env-share-release',
        hostKey: PAIRED_HOST_KEY
      },
      {
        shareId: 'share-unrelated',
        botId: 'agent-other',
        botName: 'Other Host Agent',
        ownerName: 'Owner Beta',
        environmentId: 'env-share-other',
        hostKey: OTHER_HOST_KEY
      }
    ]

    const client = makeRelayClient({
      relayHosts: () => relayHosts,
      relayedAgents: () => relayedAgents,
      phoneShares: () => phoneShares
    })
    const sharedAgents = new PhoneSharedAgents(() => FIXED_NOW)
    await sharedAgents.syncComputer('mac-1', client)
    const sharedViews = sharedAgents.views('mac-1')
    const sharedRows = sharedViews.map((view) => homeSharedAgentRow('mac-1', view, undefined, t))

    // 1. Mac paired to server H: phone reads relayed bots + direct shares -> 1 row for agent-release (share),
    //    1 relayed row for unshared agent-ops on H, and 1 share row for unrelated host K.
    const answers = await readBotComputerAnswers(client, 'mac-1')
    const liveRead = {
      answers,
      groupsByKey: {},
      accessRequests: {},
      epoch: 'e1',
      readAt: FIXED_NOW
    }
    const botsBeforeMerge = homeBotRows({
      hosts: [{ id: 'mac-1', name: 'Work Mac' }],
      hostStates: { 'mac-1': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: { 'mac-1': liveRead },
      freshHosts: new Set(['mac-1']),
      kept: {},
      hydrated: new Set(['mac-1']),
      worktreeInfo: {},
      now: FIXED_NOW,
      t
    })
    // Before merge, the relayed server lists both agent-release (with needsYou=2) and agent-ops.
    expect(
      botsBeforeMerge.rows.map((row) => (row.kind === 'bot' ? row.bot.id : '')).sort()
    ).toEqual(['agent-ops', 'agent-release'])
    expect(botsBeforeMerge.needsYou).toBe(2)
    const homeWhilePaired = mergeHomeBotRows(botsBeforeMerge, sharedRows)

    expect(
      homeWhilePaired.rows.map((row) => ({
        kind: row.kind,
        title: row.title,
        id: row.kind === 'shared' ? row.botId : row.kind === 'bot' ? row.bot.id : ''
      }))
    ).toEqual([
      { kind: 'bot', title: 'Ops Helper', id: 'agent-ops' },
      { kind: 'shared', title: 'Other Host Agent', id: 'agent-other' },
      { kind: 'shared', title: 'Release Manager', id: 'agent-release' }
    ])
    // Needs-you count from the deduplicated relayed row does not inflate the tab badge.
    expect(homeWhilePaired.needsYou).toBe(0)

    // 2. Mac sleeps / goes offline: kept relayed rows still deduplicate via persisted hostKey, and
    //    the phone keeps its direct share entry + key on disk without the Mac.
    const folded = foldComputerRead('mac-1', undefined, liveRead)
    const homeWhileMacOffline = mergeHomeBotRows(
      homeBotRows({
        hosts: [{ id: 'mac-1', name: 'Work Mac' }],
        hostStates: { 'mac-1': 'disconnected' },
        unreachableHosts: new Set(['mac-1']),
        botsByHost: {},
        freshHosts: new Set(),
        kept: {
          'mac-1': { answers: folded.answers, groupsByKey: {}, lastActivity: {} }
        },
        hydrated: new Set(['mac-1']),
        worktreeInfo: {},
        now: FIXED_NOW,
        t
      }),
      sharedRows
    )
    expect(
      homeWhileMacOffline.rows.filter(
        (row) =>
          (row.kind === 'shared' && row.botId === 'agent-release') ||
          (row.kind === 'bot' && row.bot.id === 'agent-release')
      )
    ).toHaveLength(1)
    expect(sharedAgents.find('mac-1', 'env-share-release')).toBeDefined()

    // 3. Mac removes H's pairing: Mac no longer relays H, phone share list is unchanged -> still 1 share row.
    relayHosts = []
    await sharedAgents.syncComputer('mac-1', client)
    const answersAfterUnpair = await readBotComputerAnswers(client, 'mac-1')
    const viewsAfterUnpair = sharedAgents.views('mac-1')
    const sharedRowsAfterUnpair = viewsAfterUnpair.map((view) =>
      homeSharedAgentRow('mac-1', view, undefined, t)
    )
    const homeAfterUnpair = mergeHomeBotRows(
      homeBotRows({
        hosts: [{ id: 'mac-1', name: 'Work Mac' }],
        hostStates: { 'mac-1': 'connected' },
        unreachableHosts: new Set(),
        botsByHost: {
          'mac-1': {
            answers: answersAfterUnpair,
            groupsByKey: {},
            accessRequests: {},
            epoch: 'e1',
            readAt: FIXED_NOW + 1000
          }
        },
        freshHosts: new Set(['mac-1']),
        kept: {},
        hydrated: new Set(['mac-1']),
        worktreeInfo: {},
        now: FIXED_NOW + 1000,
        t
      }),
      sharedRowsAfterUnpair
    )
    expect(
      homeAfterUnpair.rows.map((row) => ({
        kind: row.kind,
        id: row.kind === 'shared' ? row.botId : ''
      }))
    ).toEqual([
      { kind: 'shared', id: 'agent-other' },
      { kind: 'shared', id: 'agent-release' }
    ])
  })

  it('never drops a directly paired phone computer row (local executionHost)', () => {
    const directBots = homeBotRows({
      hosts: [{ id: 'direct-host-h', name: 'Team Server' }],
      hostStates: { 'direct-host-h': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: {
        'direct-host-h': {
          answers: [
            {
              key: 'direct-host-h:local',
              pairedHostId: 'direct-host-h',
              executionHost: LOCAL_EXECUTION_HOST_ID,
              hostKey: PAIRED_HOST_KEY,
              answer: {
                kind: 'bots',
                enabled: true,
                takesCreate: true,
                takesTemplates: false,
                hideBotCreated: false,
                view: DEFAULT_BOT_SIDEBAR_VIEW,
                bots: [makeAgent('agent-release', 'Release Manager', 'fw-release')],
                waits: {},
                needsYou: {}
              }
            }
          ],
          groupsByKey: {},
          accessRequests: {},
          epoch: 'e1',
          readAt: FIXED_NOW
        }
      },
      freshHosts: new Set(['direct-host-h']),
      kept: {},
      hydrated: new Set(['direct-host-h']),
      worktreeInfo: {},
      now: FIXED_NOW,
      t
    })
    const merged = mergeHomeBotRows(directBots, [
      homeSharedAgentRow(
        'mac-1',
        {
          environmentId: 'env-share-release',
          shareId: 'share-paired',
          botId: 'agent-release',
          botName: 'Release Manager',
          ownerName: 'Owner Alpha',
          hostKey: PAIRED_HOST_KEY,
          link: 'live',
          holds: false,
          held: []
        },
        undefined,
        t
      )
    ])
    expect(merged.rows.some((row) => row.kind === 'bot' && row.bot.id === 'agent-release')).toBe(
      true
    )
  })
})
