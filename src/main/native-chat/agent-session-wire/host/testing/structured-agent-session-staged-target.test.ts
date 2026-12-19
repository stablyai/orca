import { recoverBotSwitch } from '../../../../runtime/agent-session/installation/bot-switch-recovery'
import { writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  botChatPick,
  planBotChatPick,
  retainHomePick
} from '../../../../bots/bot-provider-coordination'
import {
  beginBotSwitch,
  openBotSwitchJournal,
  stopBotSwitchJournal,
  enterBotChat,
  enterAutomationSeat,
  waitForBotSwitch
} from '../../../../bots/bot-switch-journal'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { savedStructuredAgentSessionStatus } from '../../observations/structured-agent-session-saved-status'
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
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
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

describe('staged target selection for non-composer wakes', () => {
  it('rejects a stale preview without replacing a newer staged selection', async () => {
    const current = await createIdleRig()
    expect((await stageTarget(current, { agent: 'codex' })).ok).toBe(true)
    expect((await stageTarget(current, null, () => false)).ok).toBe(false)
    expect(current.store.getConversation(SESSION)?.stagedTargetSelection?.agent).toBe('codex')
  })

  it.each([false, true])(
    'retains an explicit Home model but only restores writeback on rollback (commit=%s)',
    async (commit) => {
      const current = await createIdleRig()
      await openBotSwitchJournal(current.store, current.root, () => undefined)
      expect((await stageTarget(current, AGY_PICK)).ok).toBe(true)
      const planned = planBotChatPick(
        { scope: 'home', active: 'claude', current: AGY_PICK },
        AGY_PICK,
        { agent: AGY_PICK.agent, model: 'new-default' }
      )
      const batch = await beginBotSwitch(current.store, 'bot', [
        { session: SESSION, provider: 'claude', before: AGY_PICK, planned }
      ])
      expect(await retainHomePick(current.store, SESSION, AGY_PICK, () => true)).toBe(true)
      await batch!.finish(commit)
      await current.crashRestartHostFromDisk()
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toEqual(
        commit ? { ...AGY_PICK, botChatOnly: true } : AGY_PICK
      )
    }
  )

  it.each([
    { echo: false, batch: false },
    { echo: true, batch: false },
    { echo: false, batch: true },
    { echo: true, batch: true }
  ])(
    'never republishes a staged Home pick after restart (batch=$batch, echo=$echo)',
    async ({ echo, batch }) => {
      const sources: (string | undefined)[] = []
      const current = await createIdleRig({
        probeOwner: async () => ({ outcome: 'pid-absent' }),
        hostDeps: {
          onProviderSwitched: async (_record, _previous, _by, source) => {
            sources.push(source)
          }
        }
      })
      const planned = botChatPick('home', AGY_PICK)
      await openBotSwitchJournal(current.store, current.root, () => undefined)
      const begin = (before: typeof planned | null) =>
        beginBotSwitch(current.store, 'bot', [
          { session: SESSION, provider: 'claude', before, planned }
        ])
      const first = batch ? await begin(null) : null
      expect(
        (await stageTarget(current, AGY_PICK, undefined, first?.id, planned.botChatOnly)).ok
      ).toBe(true)
      if (batch) {
        await first!.finish(true)
        // A later same-provider setup retains the existing Home model.
        const second = await begin(planned)
        await second!.finish(true)
      }
      await current.crashRestartHostFromDisk()
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection?.botChatOnly).toBe(true)
      expect(
        (
          await current.send(
            'Use staged chat provider',
            undefined,
            echo ? { targetSelection: AGY_PICK } : {}
          ).result
        ).ok
      ).toBe(true)
      await eventually(() => expect(sources).toEqual(['bot-chat-only']))
      await current.crashRestartHostFromDisk()
      expect(current.store.getRecord(SESSION)?.botChatOverride).toBe(true)
    }
  )

  it.each([false, true])(
    'preserves an explicit Home re-pick across restart (chat only: %s)',
    async (chatOnly) => {
      const current = await createIdleRig()
      expect((await stageTarget(current, AGY_PICK)).ok).toBe(true)
      const provider = current.store.getRecord(SESSION)!.provider
      expect((await stageTarget(current, null, undefined, undefined, chatOnly)).ok).toBe(true)
      await current.crashRestartHostFromDisk()
      const saved = current.store.getRecord(SESSION)!
      expect(saved.provider).toBe(provider)
      expect(saved.stagedTargetSelection).toBeUndefined()
      expect(saved.botChatOverride).toBe(chatOnly || undefined)
    }
  )

  it('blocks sends and competing picks until the bot switch is committed', async () => {
    const current = await createIdleRig()
    const open = () => openBotSwitchJournal(current.store, current.root, () => undefined)
    const opening = open()
    expect(open()).toBe(opening)
    await opening
    const leave = enterBotChat(current.store, SESSION)!
    expect(
      await beginBotSwitch(current.store, 'bot', [
        { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
      ])
    ).toBeNull()
    leave()
    const batch = await beginBotSwitch(current.store, 'bot', [
      { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
    ])
    expect(batch).toBeTruthy()
    expect((await stageTarget(current, AGY_PICK, undefined, batch!.id)).ok).toBe(true)
    expect((await stageTarget(current, null)).ok).toBe(false)
    expect((await current.send('during switch').result).ok).toBe(false)
    expect((await current.send('group wake', undefined, { internal: true }).result).ok).toBe(false)
    await open()
    const events: string[] = []
    const waiting = waitForBotSwitch(current.store, SESSION).then(() => events.push('delivery'))
    const projection = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const finishing = batch!.finish(false, async (id) => {
      started.resolve()
      await projection.promise
      expect(current.store.getRecord(id)?.stagedTargetSelection).toBeUndefined()
      events.push('restored')
    })
    await started.promise
    expect(enterBotChat(current.store, SESSION)).toBeNull()
    projection.resolve()
    await finishing
    await waiting
    expect(events).toEqual(['restored', 'delivery'])
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect((await current.send('after rollback').result).ok).toBe(true)
  })

  it('excludes automation posts during failed rollback and protects admission after recovery', async () => {
    const current = await createIdleRig()
    await openBotSwitchJournal(current.store, current.root, () => undefined)
    const start = () =>
      beginBotSwitch(current.store, 'bot', [
        { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
      ])
    const batch = await start()
    const retired = join(current.root, 'bot-provider-switch.json.retired')
    await mkdir(retired)
    await expect(batch!.finish(false)).rejects.toThrow()
    expect(() => enterAutomationSeat(current.store, SESSION)).toThrow()
    await rm(retired, { recursive: true })
    await waitForBotSwitch(current.store, SESSION)
    const release = enterAutomationSeat(current.store, SESSION)
    expect(await start()).toBeNull()
    release()
    const next = await start()
    await next!.finish(true)
  })

  it('keeps unrelated chats available without overwriting an unreadable switch journal', async () => {
    const current = await createIdleRig()
    const file = join(current.root, 'bot-provider-switch.json')
    await writeFile(file, '{')
    let botHome = false
    await recoverBotSwitch(current.store, current.root, undefined, () => botHome)
    const leave = enterBotChat(current.store, SESSION)
    expect(leave).toBeTypeOf('function')
    leave?.()
    botHome = true
    expect(enterBotChat(current.store, SESSION)).toBeNull()
    expect(enterBotChat(current.store, 'bot-group-member-example')).toBeNull()
    await expect(beginBotSwitch(current.store, 'bot', [])).resolves.toBeNull()
    expect(await readFile(file, 'utf8')).toBe('{')
  })

  it('drains journal opening when installation times out before slot registration', async () => {
    const current = await createIdleRig()
    const opening = openBotSwitchJournal(current.store, current.root)
    await stopBotSwitchJournal(current.store)
    await opening
    expect(enterBotChat(current.store, SESSION)).toBeNull()
  })

  it('drains a retry before another store can reuse the journal', async () => {
    const current = await createIdleRig()
    const store = current.store
    await openBotSwitchJournal(store, current.root)
    const batch = await beginBotSwitch(store, 'bot', [
      { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
    ])
    const retired = join(current.root, 'bot-provider-switch.json.retired')
    await mkdir(retired)
    await expect(batch!.finish(false)).rejects.toThrow()
    const waiting = waitForBotSwitch(store, SESSION)
    expect(enterBotChat(store, SESSION)).toBeNull()
    await stopBotSwitchJournal(store)
    await expect(waiting).rejects.toThrow()
    await rm(retired, { recursive: true })
    expect(enterBotChat(store, SESSION)).toBeNull()
    await expect(beginBotSwitch(store, 'bot', [])).resolves.toBeNull()
    await current.crashRestartHostFromDisk()
    await openBotSwitchJournal(current.store, current.root)
    const replacement = await beginBotSwitch(current.store, 'bot', [])
    expect(replacement).toBeTruthy()
    await replacement!.finish(true)
  })

  it('keeps other chats usable when a known switch cannot retire during startup', async () => {
    const current = await createIdleRig({ probeOwner: async () => ({ outcome: 'pid-absent' }) })
    await openBotSwitchJournal(current.store, current.root)
    const batch = await beginBotSwitch(current.store, 'bot', [
      { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
    ])
    expect((await stageTarget(current, AGY_PICK, undefined, batch!.id)).ok).toBe(true)
    await current.crashRestartHostFromDisk()
    const retired = join(current.root, 'bot-provider-switch.json.retired')
    await mkdir(retired)
    const published: string[] = []
    await openBotSwitchJournal(current.store, current.root, undefined, (id) => {
      current.host.publishBotSwitchStatus(id)
      published.push(id)
    })
    published.length = 0
    expect(enterBotChat(current.store, SESSION)).toBeNull()
    const leave = enterBotChat(current.store, 'independent')
    expect(leave).toBeTypeOf('function')
    leave?.()
    await rm(retired, { recursive: true })
    await waitForBotSwitch(current.store, SESSION)
    expect(published).toContain(SESSION)
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect((await stageTarget(current, AGY_PICK)).ok).toBe(true)
  })

  it('holds only stale seats until committed status publication recovers', async () => {
    const current = await createIdleRig()
    await openBotSwitchJournal(current.store, current.root, () => undefined)
    const batch = await beginBotSwitch(current.store, 'bot', [
      { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK },
      { session: 'other', provider: 'claude', before: null, planned: null }
    ])
    expect((await stageTarget(current, AGY_PICK, undefined, batch!.id)).ok).toBe(true)
    let offline = true
    await expect(
      batch!.finish(true, (id) => {
        if (offline && id === SESSION) {
          throw new Error('status unavailable')
        }
      })
    ).rejects.toThrow()
    const leave = enterBotChat(current.store, 'other')
    expect(leave).toBeTypeOf('function')
    leave?.()
    expect(enterBotChat(current.store, SESSION)).toBeNull()
    offline = false
    await waitForBotSwitch(current.store, SESSION)
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject(AGY_PICK)
    expect((await stageTarget(current, null)).ok).toBe(true)
  })

  it('allows independent picks after cleanup fails and retries cleanup before switching again', async () => {
    const current = await createIdleRig()
    await openBotSwitchJournal(current.store, current.root, () => undefined)
    const start = () =>
      beginBotSwitch(current.store, 'bot', [
        { session: SESSION, provider: 'claude', before: null, planned: AGY_PICK }
      ])
    const batch = await start()
    const file = join(current.root, 'bot-provider-switch.json')
    await rm(file)
    await mkdir(file)
    await batch!.finish(true)
    expect((await stageTarget(current, AGY_PICK)).ok).toBe(true)
    await rm(file, { recursive: true })
    expect((await stageTarget(current, null)).ok).toBe(true)
    const next = await start()
    await next!.finish(true)
  })

  it.each([true, false])(
    'recovers a persisted pick after restart with Home committed=%s',
    async (committed) => {
      const current = await createIdleRig({ probeOwner: async () => ({ outcome: 'pid-absent' }) })
      const previous = { agent: 'codex', permissionMode: 'ask' }
      expect((await stageTarget(current, previous)).ok).toBe(true)
      await openBotSwitchJournal(current.store, current.root, () => undefined)
      const batch = await beginBotSwitch(current.store, 'bot', [
        { session: SESSION, provider: 'claude', before: previous, planned: AGY_PICK }
      ])
      expect(batch).toBeTruthy()
      expect((await stageTarget(current, AGY_PICK, undefined, batch!.id)).ok).toBe(true)
      await current.crashRestartHostFromDisk()
      await openBotSwitchJournal(current.store, current.root, () =>
        committed ? batch!.id : undefined
      )
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toEqual(
        committed ? AGY_PICK : previous
      )
      await current.crashRestartHostFromDisk()
      await openBotSwitchJournal(current.store, current.root, () => undefined)
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toEqual(
        committed ? AGY_PICK : previous
      )
    }
  )

  it('1. switches to staged antigravity on non-composer wake, clears staged target, writes one divider, and carries handoff', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude checked the bot item.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const staged = await stageTarget(current, AGY_PICK)
    expect(staged).toMatchObject({ ok: true, value: { stagedTargetSelection: AGY_PICK } })
    // Staging alone must not switch or write a divider.
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    const wake = await current.send('Quick reply from sidebar', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true, value: { submission: {} } })

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    const dividers = await listDividers(current)
    expect(dividers).toHaveLength(1)
    expect(dividers[0]!.body).toMatchObject({
      harnessSwitch: {
        fromAgent: 'claude',
        toAgent: 'antigravity',
        toModel: 'gemini-4-neon-medium'
      }
    })
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude checked the bot item.'
    )
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Quick reply from sidebar'
    )
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'gemini-4-neon-medium'
    )
  })

  it('2. staging back to claude (null) before wake stays on claude with zero dividers', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    expect(await stageTarget(current, null)).toMatchObject({
      ok: true,
      value: { stagedTargetSelection: null }
    })
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()

    const wake = await current.send('Quick reply after cancel', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('3. mid-turn staged switch lets claude finish, then switches to antigravity with divider for queued wake', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })
    // Claude is still running; wake must queue instead of steering into Claude.
    const wake = await current.send('Sidebar reply while busy', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'gemini-4-neon-medium'
    )
  })

  it('4. unsigned-in staged agent fails wake with agentSwitchFailed, zero divider, stays on claude, and clears staged target', async () => {
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'antigravity') {
            throw new Error('not signed in')
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const failedWake = await current.send('Wake on unsigned-in agent', undefined, {
      internal: true
    }).result
    expect(failedWake).toMatchObject({ ok: true, value: { submission: {} } })
    const failedId =
      failedWake.ok && 'submission' in failedWake.value ? failedWake.value.clientMessageId : ''

    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
      const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
      expect(page.ok).toBe(true)
      const returned = page.ok
        ? page.page.queuedMessages?.find((m) => m.messageId === failedId)
        : undefined
      expect(returned).toMatchObject({ state: 'returned' })
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    // Subsequent wake runs normally on Claude without loop-failing.
    const nextWake = await current.send('Follow-up wake on claude', undefined, { internal: true })
      .result
    expect(nextWake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  })

  it('5. provider-specific continuation retry does not inherit stagedTargetSelection', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length
    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const fields = {
      body: hostTestMessage('Continue after usage limit'),
      usageLimitContinuation: {
        turnItemId: 'turn-1',
        resetsAt: 1_800_000_000_000,
        resetFromSwitch: true as const
      }
    }
    const cont = await current.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      ...fields
    })
    expect(cont).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject({
      agent: 'antigravity'
    })
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('6. stagedTargetSelection persists across restart, publishes on statusSummary, and is consumed by next wake', async () => {
    const current = await createIdleRig({ probeOwner: async () => ({ outcome: 'pid-absent' }) })
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })

    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject(AGY_PICK)
    await current.host.history({ sessionId: SESSION, direction: 'tail' })
    await eventually(() => expect(current.host.readStatusSummary(SESSION)).toBeDefined())
    expect(current.host.readStatusSummary(SESSION)?.stagedTargetSelection).toMatchObject(AGY_PICK)

    const before = current.dispatch.mock.calls.length
    const wake = await current.send('Wake after restart', undefined, {
      internal: true,
      fence: current.store.getConversation(SESSION)!.currentFence
    }).result
    expect(wake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('7. no-op clear/stage does 0 store writes, 0 status frames, and 0 operational bumps; real stage emits 1 status frame and 0 operational bumps', async () => {
    const current = await createIdleRig()
    await eventually(() => expect(current.host.readStatusSummary(SESSION)?.status).toBe('idle'))
    await current.host.drainStatusWrites()

    const statusFrames: unknown[] = []
    const operationalEvents: unknown[] = []
    const unsubStatus = current.host.subscribeStatus({
      id: 'staged-target-test',
      emit: (event) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          statusFrames.push(event.session)
        }
      }
    })
    const unsubPub = current.host.observeConversationPublications(SESSION, {
      next: (event) => {
        if (event.kind === 'operational') {
          operationalEvents.push(event)
        }
      },
      error: () => {}
    })
    const updateSpy = vi.spyOn(current.store, 'updateRecord')
    const stagedWrites = () =>
      updateSpy.mock.calls.filter(([, command]) => command.kind === 'staged-target-selection')
    try {
      expect(await stageTarget(current, null)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: null }
      })
      expect(stagedWrites()).toHaveLength(0)
      expect(statusFrames).toHaveLength(0)
      expect(operationalEvents).toHaveLength(0)

      expect(await stageTarget(current, AGY_PICK)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: AGY_PICK }
      })
      expect(stagedWrites()).toHaveLength(1)
      await eventually(() => expect(statusFrames).toHaveLength(1))
      expect(operationalEvents).toHaveLength(0)

      updateSpy.mockClear()
      statusFrames.length = 0
      expect(await stageTarget(current, AGY_PICK)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: AGY_PICK }
      })
      expect(stagedWrites()).toHaveLength(0)
      expect(statusFrames).toHaveLength(0)
      expect(operationalEvents).toHaveLength(0)
    } finally {
      unsubStatus()
      unsubPub()
    }
  })

  it('8. internal continuation: true sends do not inherit stagedTargetSelection and preserve it for the next real wake', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length
    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const fields = { body: hostTestMessage('Write the answer now from what you already have.') }
    const cont = await current.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      ...fields,
      continuation: true
    })
    expect(cont).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject({
      agent: 'antigravity'
    })
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('9. savedStructuredAgentSessionStatus preserves stagedTargetSelection for cold-boot seeded status summaries', async () => {
    const current = await createRig()
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })
    expect(
      savedStructuredAgentSessionStatus(current.store.getConversation(SESSION)!)
        .stagedTargetSelection
    ).toMatchObject(AGY_PICK)
  })
})
