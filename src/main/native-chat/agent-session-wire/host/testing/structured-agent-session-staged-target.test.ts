import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const antigravityHome = { variable: 'CODEX_HOME', path: '/private-fixture/antigravity' } as const
const AGY_PICK = { agent: 'antigravity', options: { model: 'gemini-4-neon-medium' } } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

function agentsWithAntigravity() {
  const base = claudeAndCodexDeclared()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capabilities requiring adapter methods are stripped below.
  const noop = {} as StructuredAgentSessionAdapter
  const stripAdapterCaps = (def: NonNullable<ReturnType<typeof base.definition>>) => ({
    ...def,
    capabilities: {
      ...def.capabilities,
      fork: undefined,
      compact: false,
      threadGoal: false,
      rewind: false
    }
  })
  return new StructuredAgentRegistry([
    { definition: stripAdapterCaps(base.definition('claude')!), adapter: noop },
    { definition: stripAdapterCaps(base.definition('codex')!), adapter: noop },
    {
      definition: { ...stripAdapterCaps(base.definition('codex')!), agent: 'antigravity' },
      adapter: noop
    }
  ])
}

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      agents: agentsWithAntigravity(),
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) =>
        agent === 'antigravity' ? antigravityHome : agent === 'codex' ? codexHome : claudeHome,
      ...hostDeps
    }
  })
  return rig
}

async function createIdleRig(overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const current = await createRig(overrides)
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  return current
}

describe('staged target selection for non-composer wakes', () => {
  it('refuses a send that would inherit an agent the caller cannot use, but replays one already accepted', async () => {
    const current = await createIdleRig()
    const limited = { ...QUEUED_RIG_CALLER, readsAgent: (agent: string) => agent !== 'antigravity' }
    const messageParams = (text: string) => {
      const fields = { body: hostTestMessage(text) }
      return {
        envelope: {
          ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        ...fields,
        userSend: true as const
      }
    }
    const accepted = messageParams('Sent before the pick')
    expect(await current.host.send(limited, accepted)).toMatchObject({ ok: true, replayed: false })
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })

    expect(await current.host.send(limited, accepted)).toMatchObject({ ok: true, replayed: true })

    const refused = messageParams('Sent after the pick')
    expect(await current.host.send(limited, refused)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })
    expect(await stageTarget(current, null)).toMatchObject({ ok: true })
    expect(await current.host.send(limited, refused)).toMatchObject({ ok: true, replayed: false })
  })
})
