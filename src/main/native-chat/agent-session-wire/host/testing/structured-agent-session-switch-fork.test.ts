import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { antigravityHostAccountHome } from '../../../../antigravity/antigravity-host-acp'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { resolveStructuredAgentSessionForkIntent } from '../../acquisition/structured-agent-session-fork-intent'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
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

function claudeReply(current: QueuedMessageTestRig, turnId: string, text: string) {
  const reply = { provider: 'claude', sessionId: headNativeId(current), uuid: turnId } as const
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

/** Claude, Codex on thread A, then Claude again. A native copy succeeds unless it is Codex's and
 *  the reply is not in the thread it forks. */
async function switchedBackToClaude() {
  let now = HOST_TEST_NOW
  const copied: string[] = []
  const current = await createRig({
    // Each switch names its fresh thread after the switch time.
    now: () => now,
    wrapAdapter: (adapter) => ({
      ...adapter,
      copyConversation: async ({ checkpoint, providerSessionId }) => {
        const reply = parseAgentJournalItemKey(checkpoint?.selectedItemId ?? '')
        if (reply?.provider === 'codex' && reply.threadId !== providerSessionId) {
          throw new Error('Codex cannot find this reply in its thread')
        }
        copied.push(checkpoint?.selectedItemId ?? '')
        return { sessionId: 'fixture-native-fork' }
      }
    })
  })
  const turn = async <Reply>(
    agent: 'claude' | 'codex' | null,
    turnId: string,
    reply: () => Promise<Reply>
  ) => {
    const sent = await current.workingSend(agent ? { targetSelection: { agent } } : undefined)
    const appended = await reply()
    await current.settleAccepted(sent, turnId)
    now += 1
    return appended
  }
  const claudeA = await turn(null, 'first', () => claudeReply(current, 'first', 'CLAUDE_A_REPLY'))
  const threadA = await turn('codex', 'second', () =>
    codexReply(current, 'second', 'THREAD_A_REPLY')
  )
  await turn('claude', 'third', () => claudeReply(current, 'third', 'CLAUDE_B_REPLY'))
  return { current, copied, claudeA, threadA, turn }
}

/** Claude, Codex on thread A, Claude, then Codex on thread B. */
async function switchedBackToCodex() {
  const switched = await switchedBackToClaude()
  const { current } = switched
  const threadB = await switched.turn('codex', 'fourth', () =>
    codexReply(current, 'fourth', 'THREAD_B_REPLY')
  )
  return { ...switched, threadB }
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

  it('copies a reply from the earlier Codex thread after switching away and back', async () => {
    const { current, threadA, threadB } = await switchedBackToCodex()
    expect(threadA.threadId).not.toBe(threadB.threadId)

    const copiedOld = await forkIntent(current, SESSION, agentJournalItemKey(threadA))
    expect(copiedOld.adopt).toBeUndefined()
    const child = await openFork(current, copiedOld)
    expect(child).toContain('THREAD_A_REPLY')
    expect(child).not.toContain('CLAUDE_B_REPLY')
    expect(child).not.toContain('THREAD_B_REPLY')
    const copiedNew = await forkIntent(current, SESSION, agentJournalItemKey(threadB))
    expect(copiedNew.adopt?.providerHandle.nativeId).toBe('fixture-native-fork')
  })

  it('copies an inherited earlier-thread reply from a portable child', async () => {
    const { current, threadA } = await switchedBackToCodex()
    const child = await forkIntent(current, SESSION, agentJournalItemKey(threadA))
    await openFork(current, child)

    const grandchild = await forkIntent(
      current,
      child.envelope.sessionId,
      agentJournalItemKey(threadA)
    )
    expect(grandchild.adopt).toBeUndefined()
    expect(await openFork(current, grandchild)).toContain('THREAD_A_REPLY')
  })

  it('copies a reply from the earlier Claude session natively after switching away and back', async () => {
    const { current, copied, claudeA } = await switchedBackToClaude()
    expect(current.store.requireWritableRecord(SESSION).provider).toBe('claude')
    expect(headNativeId(current)).not.toBe(claudeA.sessionId)

    const copiedA = await forkIntent(current, SESSION, agentJournalItemKey(claudeA))
    expect(copiedA.adopt?.providerHandle.nativeId).toBe('fixture-native-fork')
    expect(copied).toEqual([agentJournalItemKey(claudeA)])
  })

  it('keeps an unpinned same-workspace fork at the source workspace directory when agentCwd is configured', async () => {
    let configuredAgentCwd: string | undefined
    const current = await createRig({
      hostDeps: {
        resolveWorkspacePath: async () => '/task-root',
        resolveProjectAgentLaunchDirectory: async () => configuredAgentCwd
      },
      wrapAdapter: (adapter) => ({
        ...adapter,
        copyConversation: async () => ({ sessionId: 'fixture-native-fork' })
      })
    })
    const first = await current.workingSend()
    const reply = await claudeReply(current, 'first', 'UNPINNED_REPLY')
    await current.settleAccepted(first, 'first')
    expect(current.store.requireWritableRecord(SESSION).launchDirectory).toBeUndefined()

    configuredAgentCwd = '/task-root/repo-a'
    const intent = await forkIntent(current, SESSION, agentJournalItemKey(reply))
    expect(intent.hostLaunchDirectory).toBe('/task-root')
  })

  it('leaves an unpinned same-workspace fork unpinned when no project agentCwd applies', async () => {
    const current = await createRig({
      hostDeps: {
        resolveWorkspacePath: async () => '/single-repo',
        resolveProjectAgentLaunchDirectory: async () => undefined
      },
      wrapAdapter: (adapter) => ({
        ...adapter,
        copyConversation: async () => ({ sessionId: 'fixture-native-fork' })
      })
    })
    const first = await current.workingSend()
    const reply = await claudeReply(current, 'first', 'UNPINNED_SINGLE_REPLY')
    await current.settleAccepted(first, 'first')

    const intent = await forkIntent(current, SESSION, agentJournalItemKey(reply))
    expect(intent.hostLaunchDirectory).toBeUndefined()
  })
})
