import { expect, it } from 'vitest'
import { makeTestBot } from './core/bot.test-fixture'
import { BotModelRelayController } from './bot-model-relay-controller'
import { BotModelRelayStore } from './bot-model-relay-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../providers/accounts/automatic-switch-adapter'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const

it('relays a real usage-limit end once account switching finds no other account', async () => {
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'v0',
    hasOtherAccount: () => false,
    switch: async ({ cuts }) => ({ reasons: [{ cut: cuts[0]!, reason: 'no-other-account' }] })
  }
  const rig = await createQueuedMessageTestRig({
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('w1'),
      workspaceKind: 'folder'
    },
    attach: { accountHome: codexHome },
    acquiredAccountHome: () => codexHome,
    now: () => NOW + 1000,
    hostDeps: {
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
    },
    usageLimitAutoContinue: {
      accountWitness: () => codexHome.path,
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['codex', adapter]
      ])
    }
  })
  const store = new BotModelRelayStore({ read: () => null, write: async () => {} })
  const warnings: unknown[] = []
  const bot = makeTestBot({
    id: 'relay-bot',
    agent: 'codex',
    launch: { model: 'gpt-5.6-luna' },
    folderWorkspaceId: 'w1',
    modelRelay: {
      enabled: true,
      backups: [{ slot: 2, enabled: true, agent: 'claude', launch: { model: 'claude-opus-4-8' } }]
    }
  })
  const controller = new BotModelRelayController({
    bots: () => [bot],
    store,
    host: () => rig.host,
    watchHost: () => () => {},
    now: () => NOW + 1000,
    log: (...args) => warnings.push(args)
  })
  try {
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    rig.host.deps.launchAccountHome = async (record) => record.accountHome
    await rig.host.setSessionTabVisibility(SESSION, true)
    controller.start()
    const { journal } = await rig.host.conversation(SESSION)
    const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
    const delivery = rig.host.collaboratorsForTests().clientDelivery
    const turn = { provider: 'orca' as const, clientMessageId: 'limited' }
    const append = async (body: Parameters<typeof journal.appendItem>[1], own = false) => {
      await journal.appendItem(
        own ? { provider: 'orca', clientMessageId: 'limit-row' } : turn,
        body,
        {
          fence,
          turnScope: own
            ? { kind: 'turn', turnItemId: agentJournalItemKey(turn) }
            : AGENT_JOURNAL_THREAD_SCOPE
        }
      )
      delivery.publishJournal(SESSION, journal)
      await delivery.drainStatusWrites()
    }
    const base = { kind: 'turn' as const, turnId: 'limited', providerTurnId: 'limited' }
    await append({ ...base, state: 'running', startedAt: NOW })
    await append(
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt: NOW + 4 * 24 * 60 * 60_000 }
          }),
          { surface: 'row' }
        )
      },
      true
    )
    await append({
      ...base,
      state: 'completed',
      outcome: 'failure',
      startedAt: NOW,
      completedAt: NOW + 10
    })
    await eventually(() => {
      expect({ slot: store.get(bot.id).activeSlot, warnings }).toEqual({ slot: 2, warnings: [] })
      expect(rig.store.getRecord(SESSION)?.provider).toBe('claude')
    })
    expect(await controller.turnTakenOver(SESSION, ['limited'])).toBe(true)
    expect(await controller.turnTakenOver(SESSION, ['a-turn-that-never-failed'])).toBe(false)
  } finally {
    controller.dispose()
    await rig.dispose()
  }
})
