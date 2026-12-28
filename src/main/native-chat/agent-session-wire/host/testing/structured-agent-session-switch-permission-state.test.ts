import * as handoff from '../../operations/structured-agent-session-provider-handoff'
import { expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { createConfiguredPermissionMode } from '../../../../bots/chats/bot-provider-switch-sync'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

it('keeps the account home and permission consistent when Settings change after account lookup', async () => {
  let configured: AgentChatPermissionChoice = 'full-access'
  let accountResolved = false
  const ownHome = { variable: 'CODEX_HOME', path: '/private-fixture/own' } as const
  const fullHome = { variable: 'CODEX_HOME', path: '/private-fixture/full-access' } as const
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (_agent, _record, mode) => {
        accountResolved = true
        return mode === 'own' ? ownHome : fullHome
      },
      configuredPermissionMode: createConfiguredPermissionMode({
        botOfRecord: () => null,
        getSettings: () => {
          const settings = {
            agentPermissionDefault: 'full-access' as const,
            agentPermissionOverrides: { codex: configured }
          }
          if (accountResolved && configured === 'full-access') {
            queueMicrotask(() => {
              configured = 'own'
            })
          }
          return settings
        }
      })
    }
  })
  try {
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'first')
    expect(
      await rig.send('Switch', undefined, { targetSelection: { agent: 'codex' } }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(rig.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(rig.store.getRecord(SESSION)).toMatchObject({
      permissionMode: 'own',
      accountHome: ownHome
    })
  } finally {
    await rig.dispose()
  }
})

it.each([
  ['direct', 'history'],
  ['queued', 'history'],
  ['direct', 'labels'],
  ['queued', 'labels'],
  ['direct', 'store'],
  ['queued', 'store'],
  ['childless', 'store'],
  ['childless', 'preliminary'],
  ['queued', 'flip-back']
] as const)(
  'revalidates %s switches after the %s wait without committing stale Own',
  async (path, wait) => {
    let configured: AgentChatPermissionChoice = 'own'
    let changed = false
    let accountResolved = false
    let restored = false
    const ownHome = { variable: 'CODEX_HOME', path: '/private-fixture/own' } as const
    const askHome = { variable: 'CODEX_HOME', path: '/private-fixture/ask' } as const
    const committed: { mode: string | undefined; home: unknown }[] = []
    const lookedUp: (string | undefined)[] = []
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async (_agent, _record, mode) => {
          accountResolved = true
          lookedUp.push(mode)
          if (wait === 'flip-back' && mode === 'ask' && !restored) {
            restored = true
            configured = 'own'
          }
          return mode === 'own' ? ownHome : askHome
        },
        configuredPermissionMode: createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => {
            const settings = {
              agentPermissionDefault: 'full-access' as const,
              agentPermissionOverrides: { codex: configured }
            }
            if (wait === 'preliminary' && accountResolved && !changed) {
              changed = true
              queueMicrotask(() => {
                configured = 'ask'
              })
            }
            return settings
          }
        }),
        onProviderSwitched: (record) => {
          committed.push({ mode: record.permissionMode, home: record.accountHome })
        }
      }
    })
    try {
      await rig.store.replaceSessionOptions({
        sessionId: SESSION,
        fence: rig.store.getConversation(SESSION)!.currentFence,
        permissionMode: 'full-access',
        now: 1_700_000_000_000
      })
      if (path === 'childless') {
        const { lifetime } = rig.host.collaboratorsForTests()
        await rig.host.serialize(SESSION, () =>
          lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
        )
      }
      const first = path === 'childless' ? null : await rig.workingSend()
      if (path === 'direct') {
        await rig.settleAccepted(first!, 'first')
      }
      if (wait === 'history' || wait === 'flip-back') {
        const reads = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal.reads
        const read = reads.continuationContext.bind(reads)
        vi.spyOn(reads, 'continuationContext').mockImplementation(async (args) => {
          const result = await read(args)
          if (args?.checkHistoryOnly && !changed) {
            changed = true
            configured = 'ask'
          }
          return result
        })
      } else if (wait === 'labels') {
        const label = handoff.resolveSwitchModelDisplayLabel
        vi.spyOn(handoff, 'resolveSwitchModelDisplayLabel').mockImplementation(async (...args) => {
          const result = await label(...args)
          if (!changed) {
            changed = true
            configured = 'ask'
          }
          return result
        })
      } else if (wait === 'store') {
        const update = rig.store.updateRecord.bind(rig.store)
        vi.spyOn(rig.store, 'updateRecord').mockImplementation((id, command, check) => {
          if (command.kind === 'commit-provider-switch' && !changed) {
            if (path === 'childless') {
              expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeNull()
              expect(rig.store.getRecord(SESSION)?.lease).toMatchObject({
                ownerProcess: null,
                claimStatus: 'released'
              })
            }
            changed = true
            configured = 'ask'
          }
          return update(id, command, check)
        })
      }
      const sent = rig.send('Switch', path === 'queued' ? 'queue-if-active' : undefined, {
        targetSelection: { agent: 'codex' }
      })
      expect(await sent.result).toMatchObject({ ok: true })
      if (path === 'queued') {
        await rig.settleAccepted(first!, 'first')
      }
      await eventually(() => expect(committed).toHaveLength(1))
      expect(changed).toBe(true)
      const mode = wait === 'flip-back' ? 'own' : 'ask'
      const home = wait === 'flip-back' ? ownHome : askHome
      expect(restored).toBe(wait === 'flip-back')
      expect(committed).toEqual([{ mode, home }])
      expect(rig.store.getRecord(SESSION)).toMatchObject({
        provider: 'codex',
        permissionMode: mode,
        accountHome: home
      })
      if (path === 'childless') {
        await eventually(() =>
          expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === sent.id)).toBe(true)
        )
        expect(lookedUp).toEqual(['own', 'ask'])
      }
    } finally {
      vi.restoreAllMocks()
      await rig.dispose()
    }
  }
)

it('re-applies the saved mode at ready when open switched away and the user switched back before ready', async () => {
  let running: AgentChatPermissionChoice = 'auto'
  const applied: AgentChatPermissionChoice[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true
  })
  try {
    const fence = rig.store.getConversation(SESSION)!.currentFence
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence,
      permissionMode: 'auto',
      now: 1_700_000_000_000
    })
    const originalOpen = rig.adapter.open
    rig.adapter.runningPermissionMode = () => running
    rig.adapter.applyPermissionMode = async ({ mode }) => {
      applied.push(mode)
      running = mode
    }
    vi.spyOn(rig.adapter, 'open').mockImplementationOnce(async (input) => {
      // Simulate picking Full access during open(), then switching back to Auto before ready.
      running = 'full-access'
      const result = await originalOpen(input)
      await rig.store.replaceSessionOptions({
        sessionId: SESSION,
        fence: rig.store.getConversation(SESSION)!.currentFence,
        permissionMode: 'auto',
        now: 1_700_000_000_001
      })
      return result
    })
    const sent = rig.send('Hello')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(applied).toEqual(['auto']))
    expect(running).toBe('auto')
  } finally {
    vi.restoreAllMocks()
    await rig.dispose()
  }
})
