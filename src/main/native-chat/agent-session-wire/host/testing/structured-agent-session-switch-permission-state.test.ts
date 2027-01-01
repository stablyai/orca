import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import * as handoff from '../../operations/structured-agent-session-provider-handoff'
import { expect, it, vi } from 'vitest'
import { applyAgentCopyById } from '#shared/agent-launch/catalog/agent-copies'
import {
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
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
  let running: AgentChatPermissionChoice = 'ask'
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
      return { ...result, startupPermissionMode: 'full-access' as const }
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

it('does not send an extra mode change at ready for adapters without startupPermissionMode whose running mode differs', async () => {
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
    // Simulate a busy Hermes/kept agent that deliberately keeps 'ask' during startup while launch mode is 'auto'.
    rig.adapter.runningPermissionMode = () => 'ask'
    rig.adapter.applyPermissionMode = async ({ mode }) => {
      applied.push(mode)
    }
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'first')
    expect(applied).toEqual([])
  } finally {
    vi.restoreAllMocks()
    await rig.dispose()
  }
})

it('does not fall back to the launch mode at ready when open reports startupPermissionMode unconfirmed', async () => {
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
    rig.adapter.applyPermissionMode = async ({ mode }) => {
      applied.push(mode)
    }
    vi.spyOn(rig.adapter, 'open').mockImplementationOnce(async (input) => ({
      ...(await originalOpen(input)),
      startupPermissionMode: 'unconfirmed' as const
    }))
    const sent = rig.send('Hello')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(applied).toEqual(['auto']))
  } finally {
    vi.restoreAllMocks()
    await rig.dispose()
  }
})

it('holds a send instead of replacing the process while independent background work is running on a permission mode change', async () => {
  let childMode: AgentChatPermissionChoice = 'auto'
  let bgRunning = false
  let liveViews: AgentChildWorkView[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => liveViews,
        readChildWorkHandles: () => new Set(liveViews.map((v) => v.id))
      }
    },
    wrapAdapter: (base) => ({
      ...base,
      acquire: async (input) => {
        childMode = input.permissionMode ?? 'ask'
        return base.acquire(input)
      },
      permissionModeRequiresAcquisition: (_id, mode) => (mode === 'ask') !== (childMode === 'ask'),
      // Mirror StructuredAgentSessionAdapterRouter exposing the wrapper when the live owner omits it.
      settlePermissionTransition: async () => true,
      settlesPermissionTransition: () => false,
      holdsDispatch: () => bgRunning
    })
  })
  try {
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'auto',
      now: 1_700_000_000_000
    })
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'first')
    rig.closeSession.mockClear()
    const initialChild = rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
    expect(initialChild?.phase).toBe('ready')

    // Independent background work starts after the root turn completed.
    bgRunning = true
    liveViews = [
      {
        id: 'bg-1',
        kind: 'agent',
        state: 'working',
        membership: 'live',
        firstObservedAt: 1,
        observedAt: 1,
        stoppable: true,
        invocation: { invocationId: 'inv-1', generation: 1 }
      }
    ]
    rig.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'live',
        observedAt: 1,
        child: {
          handle: { idKind: 'task_id', id: 'bg-1' },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])

    // Switch mode from Auto -> Ask (requires process replacement) and send an ordinary message.
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'ask',
      now: 1_700_000_000_001
    })
    const held = rig.send('After mode change while background runs')
    expect(await held.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
        false
      )
    )
    await rig.host.serialize(SESSION, async () => {})

    // Old child must NOT be closed/replaced, and message must NOT be dispatched under wrong mode.
    expect(rig.closeSession).not.toHaveBeenCalled()
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(initialChild)
    expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === held.id)).toBe(false)

    // Complete background work -> host must replace child and deliver the held message under Ask.
    bgRunning = false
    liveViews = []
    rig.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'ended',
        observedAt: 2,
        handle: { idKind: 'task_id', id: 'bg-1' },
        outcome: 'succeeded'
      }
    ])
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === held.id)).toBe(true)
    )
    expect(rig.closeSession).toHaveBeenCalledTimes(1)
    expect(childMode).toBe('ask')
  } finally {
    await rig.dispose()
  }
})

it('re-checks running background work right before replacing the process during input continuation', async () => {
  let childMode: AgentChatPermissionChoice = 'auto'
  let bgRunning = false
  let replacementRequested = false
  let liveViews: AgentChildWorkView[] = []
  let rigRef: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => liveViews,
        readChildWorkHandles: () => new Set(liveViews.map((v) => v.id))
      }
    },
    wrapAdapter: (base) => ({
      ...base,
      acquire: async (input) => {
        childMode = input.permissionMode ?? 'ask'
        return base.acquire(input)
      },
      permissionModeRequiresAcquisition: (_id, mode) => (mode === 'ask') !== (childMode === 'ask'),
      // Mirror StructuredAgentSessionAdapterRouter exposing the wrapper when the live owner omits it.
      settlePermissionTransition: async () => true,
      settlesPermissionTransition: () => false,
      holdsDispatch: () => bgRunning,
      dispatch: async (input) => {
        if (
          !replacementRequested &&
          input.body.blocks.some((b) => b.type === 'text' && b.text === 'Race send')
        ) {
          // Mode changes to Ask AND background work opens after prepare() already passed.
          await rigRef!.store.replaceSessionOptions({
            sessionId: SESSION,
            fence: rigRef!.store.getConversation(SESSION)!.currentFence,
            permissionMode: 'ask',
            now: 1_700_000_000_002
          })
          bgRunning = true
          liveViews = [
            {
              id: 'bg-race',
              kind: 'agent',
              state: 'working',
              membership: 'live',
              firstObservedAt: 1,
              observedAt: 1,
              stoppable: true,
              invocation: { invocationId: 'inv-race', generation: 1 }
            }
          ]
          rigRef!.host.publishChildWorkEvidence(SESSION, [
            {
              type: 'live',
              observedAt: 1,
              child: {
                handle: { idKind: 'task_id', id: 'bg-race' },
                kind: 'agent',
                residency: 'background',
                state: 'working',
                stoppable: true
              }
            }
          ])
          if (input.admitFreshInput) {
            const admitted = await input.admitFreshInput(
              () => ({ kind: 'acquire', reason: 'replaced' }),
              input.signal,
              'fresh'
            )
            if (admitted.kind === 'acquire') {
              const { StructuredAgentSessionInputNotAdmitted } =
                await import('../../delivery/structured-agent-session-input-admission')
              replacementRequested = true
              throw new StructuredAgentSessionInputNotAdmitted(undefined, admitted.reason)
            }
          }
        }
        return base.dispatch(input)
      }
    })
  })
  rigRef = rig
  try {
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'auto',
      now: 1_700_000_000_000
    })
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'first')
    rig.closeSession.mockClear()
    const initialChild = rig.host.collaboratorsForTests().sessions.get(SESSION)?.child

    const raced = rig.send('Race send')
    expect(await raced.result).toMatchObject({ ok: true })
    await eventually(() => expect(replacementRequested).toBe(true))
    await rig.host.serialize(SESSION, async () => {})

    // Re-check before replacement spared the running child and held the send.
    expect(rig.closeSession).not.toHaveBeenCalled()
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(initialChild)
    expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === raced.id)).toBe(false)

    // Background work ends -> host replaces process cleanly and delivers the held send under Ask.
    bgRunning = false
    liveViews = []
    rig.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'ended',
        observedAt: 2,
        handle: { idKind: 'task_id', id: 'bg-race' },
        outcome: 'succeeded'
      }
    ])
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === raced.id)).toBe(true)
    )
    expect(rig.closeSession).toHaveBeenCalledTimes(1)
    expect(childMode).toBe('ask')
  } finally {
    await rig.dispose()
  }
})

it.each([
  ['ask', 'full-access', 'own', undefined],
  ['own', undefined, 'full-access', 'own'],
  ['own', 'own', 'full-access', 'own']
] as const)(
  'keeps Own through a round trip with default %s, agent %s, copy %s and chat pick %s',
  async (agentPermissionDefault, claude, permission, pick) => {
    const copy = { id: 'claude.work', name: 'Work', agent: 'claude', permission } as const
    const settings = {
      agentPermissionDefault,
      agentPermissionOverrides: { claude },
      agentCopies: [copy]
    }
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      attach: { agentCopy: copy.id },
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async (agent) =>
          agent === 'codex'
            ? { variable: 'CODEX_HOME', path: '/private-fixture/codex' }
            : { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
        configuredPermissionMode: createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => settings
        })
      }
    })
    try {
      const initial = newChatPermissionModeForSettings(
        'claude',
        applyAgentCopyById(settings, copy.id)
      )
      await rig.store.replaceSessionOptions({
        sessionId: SESSION,
        fence: rig.store.getConversation(SESSION)!.currentFence,
        permissionMode: pick ?? initial!,
        now: 1_700_000_000_000
      })
      await rig.settleAccepted(await rig.workingSend(), 'first')
      for (const agent of ['codex', 'claude']) {
        const sent = await rig.workingSend({
          targetSelection: { agent },
          fence: rig.store.getConversation(SESSION)!.currentFence
        })
        await rig.settleAccepted(sent, agent)
        expect(rig.store.getRecord(SESSION)).toMatchObject({
          provider: agent,
          agentCopy: copy.id,
          permissionMode: 'own'
        })
      }
    } finally {
      await rig.dispose()
    }
  }
)

it('limits both directions of a copy switch by agent, copy, chat and queued pick', () => {
  const modes = ['ask', 'accept-edits', 'auto', 'own', 'full-access'] as const
  // Each row gives the expected results against the five columns in modes.
  const limits = {
    ask: ['ask', 'ask', 'ask', 'ask', 'ask'],
    'accept-edits': ['ask', 'accept-edits', 'accept-edits', 'accept-edits', 'accept-edits'],
    auto: ['ask', 'accept-edits', 'auto', 'auto', 'auto'],
    own: ['ask', 'accept-edits', 'auto', 'own', 'own'],
    'full-access': modes
  } as const
  const limit = (a: AgentChatPermissionChoice, b: AgentChatPermissionChoice) =>
    limits[a][modes.indexOf(b)]
  for (const [agent, other] of [
    ['claude', 'codex'],
    ['codex', 'claude']
  ] as const) {
    const supported = (mode: AgentChatPermissionChoice) =>
      agent === 'codex' && mode === 'accept-edits' ? 'ask' : mode
    const id = `${agent}.work`
    for (const setting of modes) {
      for (const permission of modes) {
        const configured = createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => ({
            agentPermissionDefault: 'ask',
            agentPermissionOverrides: { [agent]: setting },
            agentCopies: [{ id, name: 'Work', agent, permission }]
          })
        })
        for (const chat of modes) {
          const record = agentSessionRecordFixture({
            sessionId: SESSION,
            provider: other,
            agentCopy: id,
            permissionMode: chat
          })
          const expected = limit(limit(supported(setting), supported(permission)), supported(chat))
          for (const pick of [undefined, ...modes]) {
            const result = handoff.queuedPickPermissionMode(agent, pick, record, {
              agents: { definition: () => null },
              configuredPermissionMode: configured
            })
            expect
              .soft(result, [agent, setting, permission, chat, pick].join('/'))
              .toBe(pick ? limit(expected, supported(pick)) : expected)
          }
        }
      }
    }
  }
})

it('keeps a bot pin on a returning copy without a permission and honors a stricter agent override', () => {
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'codex',
    agentCopy: 'claude.work',
    permissionMode: 'full-access'
  })
  for (const [pin, claude, permission] of [
    ['ask', 'full-access', undefined],
    ['full-access', 'ask', 'full-access'],
    ['full-access', 'full-access', 'ask']
  ] as const) {
    const configured = createConfiguredPermissionMode({
      botOfRecord: () => makeTestBot({ permissionMode: pin }),
      getSettings: () => ({
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: { claude },
        agentCopies: [{ id: 'claude.work', name: 'Work', agent: 'claude', permission }]
      })
    })
    expect
      .soft(
        handoff.queuedPickPermissionMode('claude', 'full-access', record, {
          agents: { definition: () => null },
          configuredPermissionMode: configured
        })
      )
      .toBe('ask')
  }
})

it('does not turn Own into Full access away from a copy or after an agent with no approval modes', () => {
  const configured = createConfiguredPermissionMode({
    botOfRecord: () => null,
    getSettings: () => ({
      agentPermissionDefault: 'own',
      agentPermissionOverrides: { codex: 'full-access' },
      agentCopies: [{ id: 'claude.work', name: 'Work', agent: 'claude', permission: 'full-access' }]
    })
  })
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'claude',
    agentCopy: 'claude.work',
    permissionMode: 'own'
  })
  expect
    .soft(
      handoff.queuedPickPermissionMode('codex', undefined, record, {
        agents: { definition: () => null },
        configuredPermissionMode: configured
      })
    )
    .toBe('own')
  const pi = { ...record, provider: 'pi', permissionMode: undefined }
  expect(
    handoff.queuedPickPermissionMode('claude', undefined, pi, {
      agents: { definition: () => null },
      configuredPermissionMode: configured
    })
  ).toBe('own')
})
