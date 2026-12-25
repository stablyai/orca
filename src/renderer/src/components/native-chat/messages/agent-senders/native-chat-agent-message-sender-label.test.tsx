// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { readAgentSender } from '@/runtime/native-chat/agent-senders/agent-sender-index'
import * as botCatalogSnapshot from '@/lib/bot-catalog-snapshot'
import * as crossHostResolver from './resolve-cross-host-sender-bot'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  clearBotHostListing,
  listTwinBots,
  localBackupBot,
  movedBot,
  PAIRED_HOST
} from '@/components/bots/hosts/bot-host-twins.test-fixture'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  useAgentMessageSenderBot,
  useAgentMessageSenderName
} from './native-chat-agent-message-sender-label'

const HOME = 'folder:home'
const TARGET = { kind: 'environment', environmentId: 'env-1' } as const
const WORKER = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')

const workerTab = makeUnifiedTab({
  id: 'worker-tab',
  worktreeId: HOME,
  groupId: 'group',
  entityId: WORKER,
  contentType: 'agent-session',
  executionHostId: PAIRED_HOST
})

const sender: AgentMessageSender = {
  party: { address: formatOrcaSessionAddress(WORKER), terminalHandle: null, orcaSessionId: WORKER },
  name: 'Saved Bot',
  bot: true
}

function renderSender() {
  useAppStore.setState({ unifiedTabsByWorktree: { [HOME]: [workerTab] } })
  return renderHook(() => ({
    bot: useAgentMessageSenderBot(sender, HOME, TARGET),
    name: useAgentMessageSenderName(sender, HOME, TARGET)
  })).result
}

afterEach(() => {
  cleanup()
  clearBotHostListing()
  useAppStore.setState({
    agentSenderPublicationsByHost: {},
    ownLineageInstallationId: undefined,
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    removedRuntimeEnvironmentIds: new Set()
  })
  vi.restoreAllMocks()
})

it("names a paired worker's sender by the bot on the paired host, not a local copy sharing its home", () => {
  listTwinBots([movedBot])
  const result = renderSender()
  expect(result.current.bot).toBe(movedBot)
  expect(result.current.name).toBe('Bot')
})

it('keeps the saved name while the paired host lists no matching bot', () => {
  listTwinBots([])
  const result = renderSender()
  expect(result.current.bot).toBeNull()
  expect(result.current.name).toBe('Saved Bot')
})

it('resolves a cross-machine bot sender from the paired host catalog without subscribing for non-bot rows', () => {
  listTwinBots([movedBot])
  const pairedStatus = {
    runtimeId: 'rt-env-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    machineName: 'Studio Mac',
    hostDescriptor: { installationId: 'install-paired' }
  }
  useAppStore.setState({
    ownLineageInstallationId: 'install-local',
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map([
      [
        'env-1',
        {
          checkedAt: 1,
          status: pairedStatus,
          snapshot: {
            environmentId: 'env-1',
            pairingRevision: 1,
            sequence: 1,
            checkedAt: 1,
            verification: 'verified',
            transport: 'ready',
            status: pairedStatus
          }
        }
      ]
    ])
  })

  const crossHostSender: AgentMessageSender = {
    party: { address: 'bot:moved on Studio Mac', terminalHandle: null, orcaSessionId: null },
    name: 'Bot',
    bot: true,
    botId: movedBot.id,
    botHostId: 'install-paired',
    host: 'Studio Mac'
  }
  let renders = 0
  const { result } = renderHook(() => {
    renders += 1
    return useAgentMessageSenderBot(crossHostSender, HOME, { kind: 'local' })
  })
  expect(result.current).toBe(movedBot)
  const rendersAfterMount = renders

  // Also resolves when chatWorktreeId is null (e.g. collapsed fold mark with target only).
  const nullWorktree = renderHook(() =>
    useAgentMessageSenderBot(crossHostSender, null, { kind: 'local' })
  )
  expect(nullWorktree.result.current).toBe(movedBot)
  nullWorktree.unmount()

  // Unrelated useAppStore mutations must NOT wake useCrossHostSenderBot or trigger reads.
  const resolveSpy = vi.spyOn(crossHostResolver, 'resolveCrossHostSenderBotWithIndex')
  act(() => {
    useAppStore.setState({ activeWorktreeId: 'unrelated-worktree' })
  })
  expect(resolveSpy).not.toHaveBeenCalled()
  expect(renders).toBe(rendersAfterMount)

  // Unrelated host status probe update must NOT re-render the cross-host row.
  act(() => {
    const nextStatuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    nextStatuses.set('env-other', {
      checkedAt: 2,
      status: {
        ...pairedStatus,
        runtimeId: 'rt-other',
        machineName: 'Other Box',
        hostDescriptor: { installationId: 'install-other' }
      }
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: nextStatuses })
  })
  expect(renders).toBe(rendersAfterMount)

  // Revoking the matching host triggers a re-render and clears the resolved bot.
  act(() => {
    const nextStatuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    nextStatuses.set('env-1', {
      checkedAt: 3,
      status: null,
      snapshot: {
        environmentId: 'env-1',
        pairingRevision: 1,
        sequence: 2,
        checkedAt: 3,
        verification: 'blocked',
        transport: 'disconnected',
        status: pairedStatus
      }
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: nextStatuses })
  })
  expect(result.current).toBeNull()
  expect(renders).toBe(rendersAfterMount + 1)

  // Non-bot rows must not subscribe to the bot catalog at all.
  const subscribeSpy = vi.spyOn(botCatalogSnapshot, 'subscribeToBotChanges')
  const plainSender: AgentMessageSender = {
    party: { address: 'term_1 on Studio Mac', terminalHandle: null, orcaSessionId: null },
    name: 'Worker',
    host: 'Studio Mac'
  }
  const nonBot = renderHook(() => useAgentMessageSenderBot(plainSender, HOME, { kind: 'local' }))
  expect(nonBot.result.current).toBeNull()
  expect(subscribeSpy).not.toHaveBeenCalled()
})

it('maps internal orca:* system sender addresses to plain labels locally and across paired hosts', () => {
  const cases = [
    ['orca:automations', 'Automations'],
    ['orca:items', 'Items'],
    ['orca:background-tasks', 'Background tasks'],
    ['orca:side-chat', 'Side chat']
  ] as const
  for (const [address, expected] of cases) {
    const localSender: AgentMessageSender = {
      party: { address, terminalHandle: null, orcaSessionId: null },
      name: null
    }
    const pairedSender: AgentMessageSender = {
      party: { address: `${address} on Studio Mac`, terminalHandle: null, orcaSessionId: null },
      name: null
    }
    expect(renderHook(() => useAgentMessageSenderName(localSender, HOME)).result.current).toBe(
      expected
    )
    expect(renderHook(() => useAgentMessageSenderName(pairedSender, HOME)).result.current).toBe(
      `${expected} on Studio Mac`
    )
  }
})

it('resolves a same-host bot from closed side chats via shared fallback and fails closed on duplicates', () => {
  const closedSession = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
  const twin = { ...movedBot, id: 'moved-2', folderWorkspaceId: 'home-2' }
  listTwinBots([movedBot])
  const closedSender: AgentMessageSender = {
    party: {
      address: formatOrcaSessionAddress(closedSession),
      terminalHandle: null,
      orcaSessionId: closedSession
    },
    name: movedBot.name,
    bot: true
  }
  const unique = renderHook(() => useAgentMessageSenderBot(closedSender, null, TARGET))
  expect(unique.result.current).toBe(movedBot)

  act(() => {
    listTwinBots([movedBot, twin])
  })
  expect(unique.result.current).toBeNull()
})

it('requires local session evidence before taking a live bot name or avatar', () => {
  listTwinBots([movedBot])
  const chat = {
    identity: sender.party.address,
    paneKey: 'chat',
    worktreeId: HOME,
    sessionId: WORKER
  }
  useAppStore.setState({
    agentSenderPublicationsByHost: {
      [PAIRED_HOST]: {
        '*': {
          associations: [
            chat,
            {
              identity: 'dispatch:terminal',
              paneKey: 'term:leaf',
              worktreeId: HOME,
              dispatchActor: true
            }
          ],
          principals: [],
          attachments: [],
          revision: { epoch: 'test', revision: 1 }
        }
      }
    }
  })
  const resolve = (value: AgentMessageSender, dispatchId?: string) =>
    renderHook(() => ({
      bot: useAgentMessageSenderBot(value, HOME, TARGET, dispatchId),
      name: useAgentMessageSenderName(value, HOME, TARGET, dispatchId)
    })).result.current
  const peer = { ...sender, party: { ...sender.party, orcaSessionId: null } }
  for (const value of [
    peer,
    { ...peer, teammate: true } as const,
    { ...sender, teammate: true } as const
  ]) {
    expect(resolve(value)).toEqual({ bot: null, name: sender.name })
  }
  expect(resolve({ ...sender, bot: undefined }).bot).toBe(movedBot)
  expect(resolve({ ...peer, bot: undefined }, 'missing').bot).toBeNull()
  const start = (id: string, orcaSessionId: typeof WORKER | null) =>
    resolve(
      { name: 'Worker', party: { address: `dispatch:${id}`, terminalHandle: null, orcaSessionId } },
      id
    )
  expect(start('terminal', null).bot).toBeNull()
  expect(start('chat', WORKER)).toEqual({ bot: movedBot, name: movedBot.name })
})

it('excludes the receiving host even when a peer label names an attached chat', () => {
  listTwinBots([])
  const principal = { peerFingerprint: 'exec', homePeerFingerprint: 'home' }
  const publication = { revision: { epoch: 'test', revision: 1 }, associations: [] }
  const attachment = {
    identity: sender.party.address,
    paneKey: 'chat',
    worktreeId: HOME,
    sessionId: WORKER,
    homePeerFingerprint: principal.homePeerFingerprint
  }
  useAppStore.setState({
    agentSenderPublicationsByHost: {
      local: { '*': { ...publication, principals: [principal], attachments: [] } },
      [PAIRED_HOST]: {
        '*': {
          ...publication,
          peerFingerprint: principal.peerFingerprint,
          principals: [],
          attachments: [attachment]
        }
      }
    }
  })
  expect(readAgentSender(useAppStore.getState(), 'local', attachment.identity)?.host).toBe(
    PAIRED_HOST
  )
  const peer = {
    ...sender,
    party: { ...sender.party, orcaSessionId: null },
    botId: localBackupBot.id
  }
  const { result } = renderHook(() => useAgentMessageSenderBot(peer, HOME, { kind: 'local' }))
  expect(result.current).toBeNull()
})
