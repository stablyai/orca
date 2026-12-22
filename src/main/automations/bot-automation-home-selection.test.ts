import { afterEach, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { runtimeBotAutomationSessions } from '../bots/bot-automation-sessions'
import { botLocation } from '../bots/bot-home-wiring.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionAcquireInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runWithActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import { bot, storeWith, TURN_ENDED } from './automation-launch.test-fixture'
import { createBotAutomationDispatcher } from './bot-automation-launch'
import { resolveBotAutomationRunTarget } from './bot-run-target'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('starts a following schedule on the confirmed Home agent before Home gets a message', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  const location = botLocation(bot.folderWorkspaceId)
  const starts = new Map<string, StructuredAgentSessionAcquireInput>()
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: 'home-chat',
    location,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: (input) => {
        starts.set(input.identity.sessionId, input)
        return adapter.acquire(input)
      }
    })
  })
  try {
    testState.dir = rig.root
    setStructuredAgentSessionHost(rig.host)
    const { store, automation } = await storeWith({
      enabled: true,
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'none' }
    })
    const pinned = store.createAutomation({
      ...automation,
      bot: {
        ...automation.bot!,
        agentSetup: { agent: 'claude', launch: { model: 'claude-sonnet-4-6' } }
      }
    })
    vi.mocked(store.getBots).mockReturnValue([
      {
        ...bot,
        agent: 'claude',
        chatAgent: 'claude',
        launch: { model: 'claude-opus-4-6', options: { effort: 'max', fastMode: 'true' } }
      }
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host uses fixture accounts and no external services.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      requireStore: () => store,
      getOrchestrationDb: () => ({ recordBotConversationActsFor: () => {} }),
      resolveStructuredAgentSessionCreateIntent: async ({
        envelope,
        agent
      }: Parameters<OrcaRuntimeService['resolveStructuredAgentSessionCreateIntent']>[0]) => ({
        envelope,
        agent,
        provider: agent,
        location,
        runtimeKind: 'native',
        accountHome:
          agent === 'codex'
            ? { variable: 'CODEX_HOME', path: '/fixture/codex' }
            : { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' }
      })
    } as unknown as OrcaRuntimeService
    const dispatch = createBotAutomationDispatcher(runtimeBotAutomationSessions(runtime), {
      watch: async () => ({ next: async () => TURN_ENDED, dispose: () => {} }),
      deliver: async () => ({ status: 'completed' }),
      couldNotStart: () => {}
    })
    let due = automation.nextRunAt!
    async function launch(saved: Automation) {
      const target = resolveBotAutomationRunTarget(store, saved.bot!)
      if (!target.ok) {
        throw new Error(target.error)
      }
      const run = store.createAutomationRun(saved, due, 'scheduled')
      due += 30 * 60_000
      const sent = Promise.withResolvers<string>()
      rig.dispatch.mockImplementationOnce(async ({ sessionId }) => {
        sent.resolve(sessionId)
        return { state: 'admitted' }
      })
      const { chatSessionId } = await dispatch({
        automation: saved,
        run,
        target,
        gate: createAutomationLaunchGate(() => true)
      })
      const recipient = await sent.promise
      expect(recipient).toBe(chatSessionId)
      const start = starts.get(recipient)!
      return {
        agent: start.identity.agent,
        account: start.launch?.accountHome,
        options: start.options
      }
    }
    async function pick(targetSelection: StructuredAgentSessionTargetSelection | null) {
      const envelope = rig.envelope(
        { targetSelection },
        'agentSession.setTargetSelection',
        hostTestOperationId()
      )
      const staged = await runWithActiveRpcCaller({ kind: 'desktop' }, () =>
        rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, { envelope, targetSelection })
      )
      expect(staged.ok).toBe(true)
    }
    const targetSelection = {
      agent: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' }
    } as const
    await pick({ agent: 'codex', options: { model: 'gpt-5.3-codex', effort: 'low' } })
    await pick(targetSelection)
    expect(await launch(automation)).toEqual({
      agent: 'codex',
      account: { variable: 'CODEX_HOME', path: '/fixture/codex' },
      options: { model: 'gpt-5.4', effort: 'high' }
    })
    expect(rig.store.getRecord('home-chat')).toMatchObject({
      provider: 'claude',
      stagedTargetSelection: targetSelection
    })
    expect(await launch(pinned)).toMatchObject({
      agent: 'claude',
      options: { model: 'claude-sonnet-4-6' }
    })
    await pick(null)
    expect(await launch(automation)).toMatchObject({
      agent: 'claude',
      account: { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' },
      options: { model: 'claude-opus-4-6', effort: 'max', fastMode: 'true' }
    })
  } finally {
    await closeTestStores()
    await rig.dispose()
  }
})
