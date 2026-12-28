import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { antigravityHostAccountHome } from '../../../../antigravity/acp/antigravity-host-acp'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/acp/antigravity-acp-launch-spec'
import { resolveStructuredAgentSessionForkIntent } from '../../acquisition/structured-agent-session-fork-intent'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      resolveWorkspacePath: async () => '/tmp',
      ...hostDeps
    }
  })
  return rig
}

function headNativeId(current: QueuedMessageTestRig): string {
  return current.store.requireWritableRecord(SESSION).providerHandleChain.at(-1)!.handle.nativeId
}

async function appendReply<Reply extends AgentJournalItemIdentity>(
  current: QueuedMessageTestRig,
  reply: Reply,
  text: string
): Promise<Reply> {
  current
    .providerEvents()
    .appendItem(
      reply,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
  return reply
}

function codexReply(current: QueuedMessageTestRig, turnId: string, text: string) {
  const reply = { provider: 'codex', threadId: headNativeId(current), turnId, ordinal: 1 } as const
  return appendReply(current, reply, text)
}

function forkIntent(current: QueuedMessageTestRig, sessionId: string, throughItemId: string) {
  const record = current.store.requireWritableRecord(SESSION)
  return resolveStructuredAgentSessionForkIntent({
    host: current.host,
    agent: record.provider,
    location: record.location,
    forkFrom: { sessionId, throughItemId },
    envelope: { sessionId: randomUUID(), clientOperationId: hostTestOperationId() }
  })
}

async function openFork(
  current: QueuedMessageTestRig,
  intent: Awaited<ReturnType<typeof forkIntent>>
): Promise<string> {
  const attach = hostTestAttachParams(null, { providerHandle: undefined, ...intent })
  expect(await current.host.attach(QUEUED_RIG_CALLER, attach)).toMatchObject({ ok: true })
  return JSON.stringify(
    await current.host.history({ sessionId: intent.envelope.sessionId, direction: 'tail' })
  )
}

describe('forking a reply across an in-chat provider switch', () => {
  it('copies the older ACP reply through its boundary and keeps native copying for the Codex reply', async () => {
    const baseAgents = claudeAndCodexDeclared()
    const agents = new StructuredAgentRegistry([
      ...baseAgents.registrations(),
      {
        definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
        adapter: baseAgents.registration('codex')!.adapter
      }
    ])
    const current = await createRig({
      attach: {
        agent: 'antigravity',
        provider: 'antigravity',
        providerHandle: undefined,
        accountHome: antigravityHostAccountHome('/private-fixture/agy')
      },
      hostDeps: { agents },
      wrapAdapter: (adapter) => ({
        ...adapter,
        copyConversation: async ({ checkpoint }) => {
          if (!checkpoint?.turnId) {
            throw new Error('Codex cannot read the Antigravity reply')
          }
          return { sessionId: 'fixture-native-fork' }
        }
      })
    })
    const first = await current.workingSend()
    const older = await appendReply(
      current,
      { provider: 'legacy', agent: 'antigravity', sessionId: THREAD, recordId: 'older' },
      'ANTIGRAVITY_REPLY'
    )
    await current.settleAccepted(first, 'first')

    const second = await current.workingSend({ targetSelection: { agent: 'codex' } })
    expect(current.store.requireWritableRecord(SESSION).provider).toBe('codex')
    const newer = await codexReply(current, 'second', 'CODEX_REPLY')
    await current.settleAccepted(second, 'second')

    const copiedOld = await forkIntent(current, SESSION, agentJournalItemKey(older))
    expect(copiedOld.adopt).toBeUndefined()
    const child = await openFork(current, copiedOld)
    const original = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(child).toContain('ANTIGRAVITY_REPLY')
    expect(child).not.toContain('CODEX_REPLY')
    expect(JSON.stringify(original)).toContain('CODEX_REPLY')
    const copiedNew = await forkIntent(current, SESSION, agentJournalItemKey(newer))
    expect(copiedNew.adopt?.providerHandle.nativeId).toBe('fixture-native-fork')
  })
})

it('opens a native Codex fork in the home that holds the latest reply after an account switch', async () => {
  const original = { variable: 'CODEX_HOME', path: '/private-fixture/original' }
  rig = await createQueuedMessageTestRig({
    hostDeps: { resolveWorkspacePath: async () => '/tmp' },
    attach: { accountHome: original },
    restartable: true,
    acquiredAccountHome: () => codexHome,
    wrapAdapter: (adapter) => ({
      ...adapter,
      copyConversation: async ({ accountHome }) => {
        if (!('path' in accountHome) || accountHome.path !== codexHome.path) {
          throw new Error('This home has no copy of the latest turn')
        }
        return { sessionId: 'fixture-codex-fork' }
      }
    })
  })
  const turn = await rig.workingSend()
  const reply = await codexReply(rig, 'latest', 'After switching accounts')
  await rig.settleAccepted(turn, 'latest')

  const intent = await forkIntent(rig, SESSION, agentJournalItemKey(reply))
  const child = await openFork(rig, intent)
  expect(child).toContain('After switching accounts')
  expect(rig.store.requireWritableRecord(intent.envelope.sessionId).accountHome).toEqual(codexHome)
  expect(rig.store.requireWritableRecord(SESSION).accountHome).toEqual(original)
})
