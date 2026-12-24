import { expect, it } from 'vitest'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { ACP_LAUNCH_SPECS } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

it('asks again on the next sweep after a busy wait, with no backoff or note, then switches', async () => {
  const openCodeSpec = ACP_LAUNCH_SPECS.find((spec) => spec.agent === 'opencode')!
  const profileId = '11111111-1111-4111-8111-111111111111'
  const home = {
    kind: 'opencode' as const,
    locator: { kind: 'managed' as const, managedProfileId: profileId }
  }
  let now = NOW + 1
  let waits = 2
  let committed = 0
  let calls = 0
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    rig = await createQueuedMessageTestRig({
      hostDeps: {
        agents: structuredAgentsDeclaringNothing([acpStructuredAgentDefinition(openCodeSpec)])
      },
      attach: {
        provider: 'opencode',
        agent: 'opencode',
        providerHandle: undefined,
        accountHome: home
      },
      acquiredAccountHome: () => home,
      accountKey: () => profileId,
      now: () => now,
      usageLimitAutoContinue: {
        isAccountSwitchingEnabled: () => true,
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          [
            'opencode',
            {
              provider: 'opencode',
              label: 'OpenCode',
              after: () => 0,
              idle: () => true,
              // Unchanged state would back off an attempt that decided something.
              stateKey: () => 'unchanged',
              switch: async (request): Promise<AutomaticAccountSwitchResult | undefined> => {
                calls += 1
                const trigger = request.cuts[0]!
                if (waits-- > 0) {
                  return { reasons: [], deferred: [trigger] }
                }
                return request.commitAtCut(trigger, async () => {
                  committed += 1
                  return trigger
                })
              }
            }
          ]
        ])
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 60 * 60_000,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    const notes = async () =>
      (await readTestJournalSnapshot(journal)).items.filter((item) => item.body.kind === 'status')
    const limitNotice = await notes()

    await host.usageLimitContinue.tick()
    now += 10_000
    await host.usageLimitContinue.tick()
    expect({ calls, committed, notes: await notes() }).toEqual({
      calls: 2,
      committed: 0,
      notes: limitNotice
    })

    now += 10_000
    await host.usageLimitContinue.tick()
    expect({ calls, committed }).toEqual({ calls: 3, committed: 1 })
    expect((await notes()).map((item) => item.body)).toContainEqual(
      expect.objectContaining({
        text: 'Switched this host to the next OpenCode account automatically.'
      })
    )
  } finally {
    await rig?.dispose()
  }
})
