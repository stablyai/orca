import { expect, it } from 'vitest'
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
