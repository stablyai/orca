import { botHomeSwitchKey } from '#shared/bots/settings/bot-agent-setup'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { createBotDefaultTargetResolver } from '../../../../bots/chats/bot-provider-switch-sync'
import { offersOpenCodeProviders } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { acpLaunchSpecFor } from '../../../../agent-acp/acp-launch-registry'
import { CODEX_STRUCTURED_AGENT } from '../../../../codex/structured/launch/codex-structured-agent-definition'
import {
  replacementOpenCodeHome,
  stopOpenCodeChats
} from '../../../../opencode/accounts/opencode-account-removal'
import { StructuredAgentSessionAdapterRouter } from '../../providers/structured-agent-session-adapter-router'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const piHome = { variable: 'PI_CODING_AGENT_DIR', path: '/private-fixture/pi' } as const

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
      resolveSwitchAccountHome: async (agent) =>
        agent === 'codex' ? codexHome : agent === 'pi' ? piHome : claudeHome,
      ...hostDeps
    }
  })
  return rig
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function listDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

describe('send-bound in-chat switching at handover', () => {
  it('keeps the proposal, evidence and revised constraint past narrated checks', async () => {
    const current = await createRig()
    const check = async (id: string, head: string, reply: string) => {
      const events = current.providerEvents()
      events.appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: id },
        {
          kind: 'tool-call',
          callId: id,
          name: 'shell',
          input: { command: 'check' },
          state: 'completed',
          output: { head, byteLength: head.length, digest: id, truncated: false }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await appendAssistantReply(current, reply, id)
    }
    const send = async (text: string) => {
      const { id, result: sent } = current.send(text)
      await sent
      await eventually(() =>
        expect(current.dispatch.mock.calls.at(-1)![0].clientMessageId).toBe(id)
      )
      return id
    }
    const first = await current.workingSend()
    await check('readers', '17 live readers', 'Propose keeping the archive for 30 days.')
    await current.settleAccepted(first, 'one')
    const confirmation = await send('Confirmed. Keep the archive read-only for 30 days.')
    for (let i = 0; i < 8; i++) {
      await check(`check-${i}`, String(i).repeat(2000), 'x'.repeat(5400))
    }
    await current.settleAccepted(confirmation, 'two')
    await current.settleAccepted(await send('Change retention to 60 days.'), 'three')
    const next = current.send('Continue', undefined, { targetSelection: { agent: 'codex' } })
    await next.result
    await eventually(() =>
      expect(current.dispatch.mock.calls.at(-1)![0].clientMessageId).toBe(next.id)
    )
    const text = dispatchedText(current.dispatch.mock.calls.at(-1)!)
    expect(text).toMatch(
      /17 live readers.*Propose keeping.*read-only for 30 days.*777777.*Change retention to 60 days.*Continue/s
    )
  })

  it('keeps prior chat history out of a self-contained Autopilot provider switch', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Private earlier note', 'turn-1')
    await current.settleAccepted(first, 'first')
    const brief = '[Orca Autopilot · self-contained task v1]\nImplement the approved plan'
    const before = current.dispatch.mock.calls.length
    await current.send(brief, undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    const call = current.dispatch.mock.calls[before]!
    expect(dispatchedText(call)).toContain(brief)
    expect(dispatchedText(call)).not.toContain('Private earlier note')
    await current.settleAccepted(call[0].clientMessageId, 'codex-1')
    const fence = current.store.getConversation(SESSION)!.currentFence
    const second = current.send(brief, undefined, { fence })
    await second.result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).not.toContain(
      'Private earlier note'
    )
    await current.settleAccepted(second.id, 'codex-2')
    const manual = current.send('Resume the previous discussion', undefined, { fence })
    await manual.result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 3))
    expect(dispatchedText(current.dispatch.mock.calls[before + 2]!)).toContain(
      'Private earlier note'
    )
    await current.settleAccepted(manual.id, 'codex-3')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
  })

  it('1. idle switch admits an ordinary submission, switches at handover, writes one divider, and hands off context once', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude inspected auth.ts.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const sent = await current.send('Continue on Codex', undefined, {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: { dispatchState: 'pending' } } })
    expect(sent.ok && 'queued' in sent.value).toBe(false)

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude inspected auth.ts.'
    )
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Continue on Codex')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')

    const codexId = current.dispatch.mock.calls[before]![0].clientMessageId
    await current.settleAccepted(codexId, 'codex-1')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()

    const followUp = await current.send('Second Codex turn', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(followUp).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).not.toContain(
      'Claude inspected auth.ts.'
    )
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('hands over again only when the accepted switch prompt is removed', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'The project is Marigold.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const switched = await current.workingSend({ targetSelection: { agent: 'codex' } })
    await current.settleAccepted(switched, 'switched')
    const fence = current.store.getConversation(SESSION)!.currentFence
    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    const later = await current.workingSend({ fence })
    await current.settleAccepted(later, 'later')
    await journal.appendTombstone({ provider: 'orca', clientMessageId: later }, { fence })
    const replacement = await current.workingSend({ fence })
    expect(dispatchedText(current.dispatch.mock.calls.at(-1)!)).not.toContain('Marigold')
    await current.settleAccepted(replacement, 'replacement')
    for (const clientMessageId of [replacement, switched]) {
      await journal.appendTombstone({ provider: 'orca', clientMessageId }, { fence })
    }
    await current.workingSend({ fence })
    expect(dispatchedText(current.dispatch.mock.calls.at(-1)!)).toContain(
      'The project is Marigold.'
    )
  })

  it('gives the new agent a message stopped before the switch once', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude inspected auth.ts.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const sent = current.dispatch.mock.calls.length
    const stopped = current.send('milk, eggs, bread', undefined, {
      imagePath: '/private-fixture/list.png'
    })
    expect(await stopped.result).toMatchObject({ ok: true })
    expect(await current.stop()).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(stopped.id))?.dispatchState).toBe('rejected')
    )
    expect(current.dispatch.mock.calls).toHaveLength(sent)

    const isolated = current.send('[Orca Autopilot · self-contained task v1]\nInspect the parser')
    await isolated.result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(sent + 1))
    expect(dispatchedText(current.dispatch.mock.calls[sent]!)).not.toContain('milk, eggs, bread')
    await current.settleAccepted(isolated.id, 'isolated')
    const next = current.send('Continue on Codex', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(sent + 2))
    const text = dispatchedText(current.dispatch.mock.calls[sent + 1]!)
    expect(text).toContain('Claude inspected auth.ts.')
    expect(text.split('milk, eggs, bread')).toHaveLength(2)
    expect(text.split('[image] /private-fixture/list.png')).toHaveLength(2)
  })

  it('5. Send all splits a batch where the target agent changes and switches between runs', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const batchSends: [string, { agent: 'claude' | 'codex'; options: { model: string } }][] = [
      ['Claude one', { agent: 'claude', options: { model: 'claude-opus-4-8' } }],
      ['Claude two', { agent: 'claude', options: { model: 'claude-opus-4-8' } }],
      ['Codex one', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }],
      ['Codex two', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }]
    ]
    for (const [text, targetSelection] of batchSends) {
      expect(await current.send(text, 'queue-if-active', { targetSelection }).result).toMatchObject(
        { ok: true, value: { queued: {} } }
      )
    }
    expect(await current.stop()).toMatchObject({ ok: true })
    expect(running).toBeDefined()

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages?.length) {
      throw new Error('expected published queued cards')
    }
    expect(page.page.queuedMessages[0]!.batchBlock).toBeUndefined()
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const clientMessageId = hostTestOperationId()
    const sentAll = await current.host.queued.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      batch
    })
    expect(sentAll).toMatchObject({ ok: true, value: { clientMessageId } })

    const before = current.dispatch.mock.calls.length
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Claude one')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Claude two')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).not.toContain('Codex one')

    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'batch-1')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Codex one')
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Codex two')
    expect(current.dispatch.mock.calls[before + 1]![0].executionOptions?.model).toBe('gpt-6.2-sol')
  })

  it('9a. crash before switch commit preserves targetSelection on the recovered card and switches on retry', async () => {
    let resolveAccount: ((home: typeof codexHome) => void) | undefined
    let callCount = 0
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      hostDeps: {
        resolveSwitchAccountHome: () => {
          callCount += 1
          if (callCount === 1) {
            return new Promise<typeof codexHome>((resolve) => {
              resolveAccount = resolve
            })
          }
          return Promise.resolve(codexHome)
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const sent = await current.send('Switch before crash', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(callCount).toBe(1))
    expect(resolveAccount).toBeDefined()

    await current.crashRestartHostFromDisk()
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok).toBe(true)
    const recoveredId = page.ok ? page.page.queuedMessages?.[0]?.messageId : undefined
    expect(recoveredId).toBeDefined()
    expect(await card(current, recoveredId!)).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    const before = current.dispatch.mock.calls.length
    expect(await current.sendNow(recoveredId!)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
  })

  it('9b. crash after switch commit keeps the switched provider and single divider and carries handoff on retry', async () => {
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude context before crash.', 'turn-1')
    await current.settleAccepted(first, 'first')

    // Commit switch, then crash before Codex starts/accepts.
    current.failNextStart(new AgentSessionAcquisitionRefusal('temporary', 'notSignedIn'))
    const sent = await current.send('After commit crash', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const failedId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect((await current.submission(failedId))?.dispatchState).toBe('rejected')
    })
    expect(await listDividers(current)).toHaveLength(1)

    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)

    const before = current.dispatch.mock.calls.length
    const retried = await current.send('Resend after crash', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(retried).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude context before crash.'
    )
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('12. Send all keeps later agent-split runs waiting if Run 0 fails instead of executing out of order', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    await queueClaudeThenCodex(current)
    expect(await current.stop()).toMatchObject({ ok: true })
    expect(running).toBeDefined()

    const before = current.dispatch.mock.calls.length
    await sendAllWithRun0Failing(current)

    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    const afterFail = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(afterFail.ok).toBe(true)
    expect(afterFail.ok ? afterFail.page.queuePause : null).not.toBeNull()
    const waitingCodex = afterFail.ok
      ? afterFail.page.queuedMessages?.find(
          (entry) =>
            entry.state === 'waiting' &&
            entry.body.blocks.some((b) => b.type === 'text' && b.text.includes('Codex one'))
        )
      : undefined
    expect(waitingCodex).toBeDefined()
    expect(await card(current, waitingCodex!.messageId)).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
  })
})

async function queueClaudeThenCodex(current: QueuedMessageTestRig): Promise<void> {
  const sends: [string, { agent: 'claude' | 'codex'; options?: { model: string } }][] = [
    ['Claude one', { agent: 'claude' }],
    ['Claude two', { agent: 'claude' }],
    ['Codex one', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }],
    ['Codex two', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }]
  ]
  for (const [text, targetSelection] of sends) {
    expect(await current.send(text, 'queue-if-active', { targetSelection }).result).toMatchObject({
      ok: true,
      value: { queued: {} }
    })
  }
}

async function sendAllWithRun0Failing(current: QueuedMessageTestRig): Promise<void> {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok || !page.page.queuedMessages?.length) {
    throw new Error('expected published queued cards')
  }
  const batch = {
    revision: page.page.queuedMessages[0]!.batchRevision!,
    messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
  }
  current.failNextStart(new AgentSessionAcquisitionRefusal('Claude offline', 'notSignedIn'))
  const clientMessageId = hostTestOperationId()
  const sentAll = await current.host.queued.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
      expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
    },
    batch
  })
  expect(sentAll).toMatchObject({ ok: true, value: { clientMessageId } })
}

describe('OpenCode account removal', () => {
  const id = '7c701342-5a86-4fb3-b1c8-2724337cdcec'
  const system = { kind: 'opencode', locator: { kind: 'unmanaged' } } as const
  const original = { kind: 'opencode', locator: { kind: 'managed', managedProfileId: id } } as const
  async function openChat(model?: string, fromCodex = false) {
    const accounts = ['other', 'fake'].map((label) => ({
      id: crypto.randomUUID(),
      label,
      integrations: [label],
      createdAt: 1
    }))

    const definition = acpStructuredAgentDefinition(acpLaunchSpecFor('opencode')!)
    const agents = structuredAgentsDeclaringNothing([definition, CODEX_STRUCTURED_AGENT])
    agents.definition('opencode')!.restingOptions = definition.restingOptions
    const current = await createRig({
      reportsModel: model,
      readOptions: async () => ({
        models: model ? [{ id: model, label: 'Fake M', isDefault: true, efforts: [] }] : [],
        current: { model }
      }),
      attach: fromCodex
        ? { provider: 'codex', agent: 'codex', providerHandle: undefined, accountHome: codexHome }
        : {
            provider: 'opencode',
            agent: 'opencode',
            providerHandle: undefined,
            accountHome: original
          },
      hostDeps: {
        agents,
        resolveSwitchAccountHome: async (agent, record, _mode, picked) =>
          agent === 'codex'
            ? codexHome
            : record.provider === 'codex'
              ? original
              : replacementOpenCodeHome({}, picked, record.accountHome, {
                  list: () => ({ accounts, activeAccountId: accounts[0]!.id }),
                  environmentForAccount: () => ({})
                })
      }
    })
    const remove = async () => {
      await stopOpenCodeChats(id, ['fake', 'other'], current.host)
      current.host.deps.openCodeProfileStatus = ({ accountHome: home }) =>
        'locator' in home && home.locator.kind === 'managed'
          ? home.locator.managedProfileId === id
            ? 'removed'
            : 'present'
          : undefined
    }
    return { current, remove, accounts }
  }

  it('waits for a starting chat to release the login without a live options route', async () => {
    const { current, remove } = await openChat()
    await current.host.close(SESSION, 'evict', { evictedBy: 'managed-agent-stop' })
    const release = current.holdNextStart()
    const acquiring = Promise.withResolvers<void>()
    current.starts.mockImplementationOnce(() => acquiring.resolve())
    const send = current.send('Starting', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence
    })
    expect(await send.result).toMatchObject({ ok: true })
    await acquiring.promise
    const router = new StructuredAgentSessionAdapterRouter(current.host.deps.agents, async () => {})
    current.host.deps.adapter.readOptions = router.readOptions
    const removing = remove()
    try {
      await Promise.race([
        removing,
        eventually(() => expect(current.host.reads.agentStarting(SESSION)).toBe(false))
      ])
    } finally {
      release()
    }
    await removing
    expect(current.store.getRecord(SESSION)).toMatchObject({
      lease: { claimStatus: 'released', ownerProcess: null },
      accountHome: { locator: { requiredIntegrations: ['fake', 'other'] } }
    })
  })

  it('keeps a worker on the default model when its next task moves to a compatible login', async () => {
    const { current, remove, accounts } = await openChat('fake/m')
    const first = current.send('Remember the blue folder')
    await first.result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    await current.settleAccepted(first.id, 'first')
    expect(current.store.getRecord(SESSION)?.options?.model).toBeUndefined()
    // A held file blocks the first removal after the chat has stopped.
    await stopOpenCodeChats(id, ['fake', 'other'], current.host)
    await remove()
    expect(current.store.getRecord(SESSION)?.options?.model).toBeUndefined()
    current.host.deps.hasOpenDispatch = () => true
    await current.workingSend({
      internal: true,
      fence: current.store.getRecord(SESSION)!.lease.runtimeFence
    })
    expect(current.store.getRecord(SESSION)?.accountHome).toMatchObject({
      locator: { managedProfileId: accounts[1]!.id }
    })
    expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBeUndefined()
    expect(current.setOption.mock.calls.some(([pick]) => pick.key === 'model')).toBe(false)
    expect(await listDividers(current)).toHaveLength(0)
    expect(dispatchedText(current.dispatch.mock.calls[1]!)).toContain('Remember the blue folder')
  })

  it('needs one login covering all providers for a saved chat with no known model', async () => {
    const { current, remove, accounts } = await openChat()
    const required = ['fake', 'other']
    expect(accounts.some((a) => offersOpenCodeProviders(a.integrations, required))).toBe(false)
    accounts[1]!.integrations.push('other')
    expect(offersOpenCodeProviders(accounts[1]!.integrations, required)).toBe(true)
    await remove()
    await current.workingSend({ fence: current.store.getRecord(SESSION)!.lease.runtimeFence })
    expect(current.store.getRecord(SESSION)?.accountHome).toMatchObject({
      locator: { managedProfileId: accounts[1]!.id, requiredIntegrations: ['fake', 'other'] }
    })
  })

  it.each(['dismissed', 'confirmed'])(
    'keeps the %s Home Chat choice through login recovery',
    async (choice) => {
      const confirmed = choice === 'confirmed'
      const { current, remove } = await openChat(undefined, confirmed)
      const bot = makeTestBot({
        agent: 'codex',
        chatAgent: confirmed ? 'codex' : 'opencode',
        chatSessionId: SESSION
      })
      current.host.deps.resolveDefaultTargetSelection = createBotDefaultTargetResolver({
        botOfRecord: () => bot,
        getSettings: () => undefined
      })
      const key = botHomeSwitchKey(bot, 'opencode')
      const targetSelection = confirmed ? { agent: 'opencode' as const } : null
      const expected = confirmed ? { confirmedHomeKey: key } : { defaultSwitchDismissedAt: 10 }
      current.host.deps.onProviderSwitched = Object.assign(() => {}, {
        ownerHomeSwitchKey: () => key
      })
      await current.store.updateRecord(SESSION, {
        kind: 'staged-target-selection',
        targetSelection,
        ...(confirmed ? { confirmedHomeKey: key } : { dismissedAt: 10 }),
        now: 10
      })
      await current.workingSend({ targetSelection: targetSelection ?? undefined })
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
      expect(current.store.getRecord(SESSION)).toMatchObject(expected)
      await remove()
      await current.workingSend({ fence: current.store.getRecord(SESSION)!.lease.runtimeFence })
      expect(current.store.getRecord(SESSION)).toMatchObject({
        provider: 'opencode',
        accountHome: system,
        ...expected
      })
      expect(await listDividers(current)).toHaveLength(0)
    }
  )

  it('keeps a chosen default agent when removal interrupts the previous agent', async () => {
    const { current, remove } = await openChat()
    await current.workingSend()
    await remove()
    expect(current.store.getRecord(SESSION)?.lease.claimStatus).toBe('released')
    current.host.deps.resolveDefaultTargetSelection = () => ({ agent: 'codex' })
    const lookup = vi.spyOn(current.host.deps, 'resolveSwitchAccountHome')
    await current.workingSend({ fence: current.store.getRecord(SESSION)!.lease.runtimeFence })
    expect(current.store.getRecord(SESSION)?.accountHome).toEqual(codexHome)
    expect(lookup.mock.calls.map(([agent]) => agent)).not.toContain('opencode')
  })

  it('stops a running answer before allowing the account files to be deleted', async () => {
    const { current, remove } = await openChat()
    await current.workingSend()
    await remove()
    expect(current.store.getRecord(SESSION)?.lease).toMatchObject({
      ownerProcess: null,
      claimStatus: 'released'
    })
    await current.workingSend({ fence: current.store.getRecord(SESSION)!.lease.runtimeFence })
    expect(current.store.getRecord(SESSION)?.accountHome).toEqual(system)
  })
})
