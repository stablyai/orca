import * as handoff from '../../operations/structured-agent-session-provider-handoff'
import { expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { createConfiguredPermissionMode } from '../../../../bots/bot-provider-switch-sync'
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
  ['queued', 'flip-back']
] as const)(
  'revalidates %s switches after the %s wait without committing stale Own',
  async (path, wait) => {
    let configured: AgentChatPermissionChoice = 'own'
    let changed = false
    let restored = false
    const ownHome = { variable: 'CODEX_HOME', path: '/private-fixture/own' } as const
    const askHome = { variable: 'CODEX_HOME', path: '/private-fixture/ask' } as const
    const committed: { mode: string | undefined; home: unknown }[] = []
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async (_agent, _record, mode) => {
          if (wait === 'flip-back' && mode === 'ask' && !restored) {
            restored = true
            configured = 'own'
          }
          return mode === 'own' ? ownHome : askHome
        },
        configuredPermissionMode: createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => ({
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: configured }
          })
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
      const first = await rig.workingSend()
      if (path === 'direct') {
        await rig.settleAccepted(first, 'first')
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
      } else {
        const update = rig.store.updateRecord.bind(rig.store)
        vi.spyOn(rig.store, 'updateRecord').mockImplementation((id, command, check) => {
          if (command.kind === 'commit-provider-switch' && !changed) {
            changed = true
            configured = 'ask'
          }
          return update(id, command, check)
        })
      }
      const sent = await rig.send('Switch', path === 'queued' ? 'queue-if-active' : undefined, {
        targetSelection: { agent: 'codex' }
      }).result
      expect(sent).toMatchObject({ ok: true })
      if (path === 'queued') {
        await rig.settleAccepted(first, 'first')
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
    } finally {
      vi.restoreAllMocks()
      await rig.dispose()
    }
  }
)
