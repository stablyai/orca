import { expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { DSH_LAUNCH_SPEC } from '../dsh/dsh-acp-launch-spec'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import { canonicalStructuredSessionModel } from '../native-chat/agent-session-wire/options/structured-agent-session-pick-reply'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { hostTestAttachParams } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { botStartOptions } from './bot-start-options'
import { makeTestBot } from './bot.test-fixture'

function catalogRow(id: string, ...efforts: string[]) {
  return {
    id,
    label: id,
    isDefault: false,
    efforts: efforts.map((value) => ({ value, label: value }))
  }
}

function savedCatalog(read: AgentModelCatalogService['read']): AgentModelCatalogService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host uses only these catalog methods in this rig.
  return {
    read,
    peek: () => null,
    providerStarted: () => {},
    recordLiveListing: () => {}
  } as unknown as AgentModelCatalogService
}

it('saves only compatible efforts after a bot model switch and lets the next DSH turn proceed', async () => {
  const flash = 'deepseek-official/deepseek-v4-flash'
  const pro = 'deepseek-official/deepseek-v4-pro'
  const live = 'home-chat'
  const supported = 'supported-chat'
  const fallback = 'fallback-chat'
  const invalid = 'invalid-chat'
  const unknown = 'unknown-chat'
  const rows: AgentSessionModelCatalogResult = {
    origin: 'probe',
    fetchedAt: 1,
    models: [
      catalogRow('["deepseek-official","deepseek-v4-flash"]', 'low', 'high'),
      catalogRow('["deepseek-official","deepseek-v4-pro"]', 'low', 'max', 'default')
    ]
  }
  const attach = {
    agent: 'dsh' as const,
    provider: 'dsh',
    providerHandle: undefined,
    accountHome: { variable: 'DSH_HOME', path: '/fixture/dsh' },
    options: { model: flash }
  }
  const cur = await createQueuedMessageTestRig({
    sessionId: live,
    restartable: true,
    linksOnOpen: true,
    attach,
    hostDeps: {
      agents: new StructuredAgentRegistry([
        {
          definition: acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host invokes the rig adapter.
          adapter: {
            copyConversation: () => {
              throw new Error('unused')
            }
          } as unknown as StructuredAgentSessionAdapter
        }
      ]),
      modelCatalog: savedCatalog(async ({ sessionId }) =>
        sessionId === unknown ? { origin: 'unknown' } : rows
      )
    }
  })
  try {
    for (const [sessionId, effort] of [
      [live, 'high'],
      [supported, 'low'],
      [fallback, 'high'],
      [invalid, 'high'],
      [unknown, 'high']
    ] as const) {
      if (sessionId !== live) {
        const params = hostTestAttachParams(null, attach)
        params.envelope.sessionId = sessionId
        expect(await cur.host.create(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
      }
      const fence = cur.store.getRecord(sessionId)!.lease.runtimeFence
      await cur.store.updateRecord(sessionId, {
        kind: 'pick-option',
        args: { sessionId, fence, key: 'effort', value: effort, models: undefined, now: 1 }
      })
    }
    await cur.host.mutations.applyLaunchOptionsBatch([live], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro }
    })
    await cur.host.mutations.applyLaunchOptionsBatch([supported, fallback, unknown], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro, effort: 'max' }
    })
    await cur.host.mutations.applyLaunchOptionsBatch([invalid], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro, effort: 'high' }
    })
    expect(cur.store.getRecord(live)?.options).toEqual({ model: pro })
    expect(cur.store.getRecord(supported)).toMatchObject({
      options: { model: pro, effort: 'low' },
      launchOptionOverrides: { effort: true }
    })
    expect(cur.store.getRecord(fallback)?.options).toEqual({ model: pro, effort: 'max' })
    expect(cur.store.getRecord(fallback)?.launchOptionOverrides).toBeUndefined()
    expect(cur.store.getRecord(unknown)?.options).toEqual({ model: pro })
    expect(cur.store.getRecord(invalid)?.options).toEqual({ model: pro })
    const { result } = cur.send('Continue', undefined, {
      internal: true,
      fence: cur.store.getRecord(live)?.lease.runtimeFence
    })
    expect(await result).toMatchObject({ ok: true })
    await eventually(() => expect(cur.dispatch.mock.calls).toHaveLength(1))
    const input = cur.dispatch.mock.calls[0]![0]
    expect(input.executionOptions?.model).toBe(pro)
    expect(input.executionOptions?.effort).toBeUndefined()
    await cur.settleAccepted(input.clientMessageId, 'turn-1')
  } finally {
    await cur.dispose()
  }
})

it('uses the bot launch for foreground and background sessions and resolves advertised aliases', async () => {
  const bot = makeTestBot({
    agent: 'claude',
    launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } }
  })
  const expected = { model: 'claude-sonnet-4-6', effort: 'high' }
  expect(botStartOptions(() => ({}), bot, false)).toEqual(expected)
  expect(botStartOptions(() => ({}), bot, true)).toEqual(expected)
  const deps = {
    modelCatalog: {
      read: async () => ({
        origin: 'probe' as const,
        fetchedAt: 1,
        models: [
          {
            id: 'sonnet',
            resolvedModel: 'claude-sonnet-4-6',
            label: 'Sonnet',
            isDefault: false,
            efforts: []
          }
        ]
      })
    }
  }
  expect(await canonicalStructuredSessionModel(deps, 'claude', 'sonnet', {})).toBe(
    'claude-sonnet-4-6'
  )
  expect(await canonicalStructuredSessionModel(deps, 'claude', 'gateway/sonnet', {})).toBe(
    'gateway/sonnet'
  )
})
