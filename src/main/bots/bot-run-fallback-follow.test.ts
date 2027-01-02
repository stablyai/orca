import { afterEach, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import {
  makeAutomation,
  makeAutomationRun
} from '../automations/observation/limited-chat-run.test-fixture'
import { writeAutomationRunUsage } from '../automations/run-history/run-usage-collection'
import { resolveAutomationRunUsage } from '../claude-usage/claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState } from '../claude-usage/types'
import { resolveCodexAutomationRunUsage } from '../codex-usage/codex-automation-run-attribution'
import type { CodexUsagePersistedState } from '../codex-usage/types'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { UsageLimitFallbackEntry } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import { markChatClosingOnItsOwnTurn } from './runs/bot-run-chat-own-close'
import { watchBotTurnEnds } from './runs/bot-run-turn-watch'

const RESET = NOW + 6 * 60 * 60_000

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
})

/** A chat, on claude opus unless `agent` says codex, whose run turn hit its usage limit, with fallback entries `entries`. */
async function limitedRun(
  entries: readonly UsageLimitFallbackEntry[],
  autoContinue = true,
  more: { agent?: 'codex'; countsUsage?: true } = {}
) {
  const moves: string[] = []
  const fallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: () => [...entries],
    begin: (_id, _to, clientMessageId) => moves.push(clientMessageId),
    abort: () => {}
  }
  rig = await createQueuedMessageTestRig({
    ...(more.agent === 'codex' ? {} : { agent: 'claude' as const }),
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => autoContinue,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    hostDeps: {
      usageLimitProviderFallback: fallback,
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => ({
        variable: agent === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR',
        path: `/private-fixture/${agent}`
      })
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  await store.replaceSessionOptions({
    sessionId: SESSION,
    fence: store.getConversation(SESSION)!.currentFence,
    options: { model: more.agent === 'codex' ? 'gpt-5.5' : 'opus' },
    now: NOW
  })
  const { journal } = await host.conversation(SESSION)
  const id = await rig.workingSend()
  await rig.settleAccepted(id, 'run-item')
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET,
    userItemId: (await journal.reads.submission(id))!.providerItemId!
  })
  const watch = watchBotTurnEnds(host, { followsLimit: host, fallbackWait: { recheckMs: 20 } })
  const ended = watch.next(
    { sessionId: SESSION, clientMessageId: id, fingerprint: '' },
    more.countsUsage
  )
  return { host, store, journal, watch, ended, moves }
}

it.each([
  ['ends with the fallback agent’s turn', false],
  ['succeeds when the fallback agent’s turn closes its own chat', true]
])('a bot run whose turn hit its usage limit %s', async (_name, closesChat) => {
  const { host, store, journal, watch, ended, moves } = await limitedRun([
    { agent: 'claude', model: 'sonnet' }
  ])
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  const [move] = moves
  await rig!.settleAccepted(move!, 'moved')
  if (closesChat) {
    markChatClosingOnItsOwnTurn(SESSION)
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'moved-turn' },
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move!),
      ...(closesChat
        ? { state: 'interrupted' as const }
        : { state: 'completed' as const, outcome: 'success' as const }),
      startedAt: NOW,
      completedAt: NOW
    },
    { fence: store.getRecord(SESSION)!.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await expect(ended).resolves.toMatchObject({ outcome: 'success' })
  watch.dispose()
})

it('a bot run in a reused chat that moved leaves its Claude usage uncounted', async () => {
  const { host, store, journal, watch, ended, moves } = await limitedRun(
    [{ agent: 'claude', model: 'sonnet' }],
    true,
    { countsUsage: true }
  )
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  const [move] = moves
  await host.mutations.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: move!,
    providerIdentity: { provider: 'claude', sessionId: THREAD, uuid: 'moved-prompt' }
  })
  const turn = { provider: 'orca', clientMessageId: 'moved-turn' } as const
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'moved-reply' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done' }] },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move!),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const end = await ended
  expect(end).toMatchObject({ outcome: 'success', message: 'Done' })
  expect(end.claudeChatTurn).toBeUndefined()
  watch.dispose()
})

/** What a finished run reports when its chat's current agent logged 1,000 tokens in its session. */
async function runUsage(
  store: QueuedMessageTestRig['store'],
  reused?: { changedAgent: true | undefined }
) {
  const at = new Date(NOW).toISOString()
  const sessionId = store.getRecord(SESSION)!.providerHandleChain.at(-1)!.handle.nativeId
  const place = { locationKey: 'ws-1', projectLabel: 'p', repoId: null, worktreeId: 'ws-1' }
  const tokens = { inputTokens: 900, outputTokens: 100, cacheWriteTokens: 0 }
  const scanState = {
    enabled: true,
    lastScanStartedAt: null,
    lastScanCompletedAt: null,
    lastScanError: null
  }
  const seen = { sessionId, firstTimestamp: at, lastTimestamp: at }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run's usage reads only these fields.
  const claude = {
    scanState,
    sessions: [
      {
        ...seen,
        model: 'claude-sonnet-4-5',
        locationBreakdown: [
          { ...place, ...tokens, turnCount: 1, cacheReadTokens: 0, cacheWrite1hTokens: 0 }
        ]
      }
    ]
  } as unknown as ClaudeUsagePersistedState
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run's usage reads only these fields.
  const codex = {
    scanState,
    sessions: [
      {
        ...seen,
        primaryModel: 'gpt-5.5',
        hasMixedModels: false,
        locationBreakdown: [{ ...place, ...tokens, eventCount: 1, totalTokens: 1000 }],
        modelBreakdown: [],
        locationModelBreakdown: []
      }
    ]
  } as unknown as CodexUsagePersistedState
  const access = { refresh: async () => ({ lastScanError: null }), isScanning: () => false }
  const run = makeAutomationRun({
    status: 'completed',
    chatSessionId: SESSION,
    startedAt: NOW,
    // The rig's chat was created at NOW.
    createdAt: reused ? NOW + 1 : NOW
  })
  const automation = makeAutomation(
    reused ? { reuseSession: true } : { bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'none' } }
  )
  // The rig's clock is not the real one the collector reads.
  const atRigTime = (input: AutomationUsageInput) => ({ ...input, completedAt: NOW })
  const written = await writeAutomationRunUsage(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write calls only listAutomations on store and updateRun on runs.
    {
      store: { listAutomations: () => [automation] },
      runs: {
        updateRun: async ({ usage }: { usage: AutomationRun['usage'] }) => ({ ...run, usage })
      },
      run,
      changedAgent: reused?.changedAgent,
      claudeUsage: {
        getAutomationRunUsage: (input: AutomationUsageInput) =>
          resolveAutomationRunUsage(
            atRigTime(input),
            { ...access, getState: () => claude },
            { retryDelaysMs: [] }
          )
      },
      codexUsage: {
        getAutomationRunUsage: (input: AutomationUsageInput) =>
          resolveCodexAutomationRunUsage(atRigTime(input), { ...access, getState: () => codex })
      }
    } as unknown as Parameters<typeof writeAutomationRunUsage>[0]
  )
  return written.usage
}

/** The chat's agent is `agent`, in the one session it started after the move. */
async function movedTo(run: Awaited<ReturnType<typeof limitedRun>>, agent: 'claude' | 'codex') {
  setStructuredAgentSessionHost(run.host)
  await run.host.usageLimitContinue.tick()
  await eventually(() => expect(run.moves).toHaveLength(1))
  await eventually(() => {
    expect(run.store.getRecord(SESSION)?.provider).toBe(agent)
    expect(run.store.getRecord(SESSION)?.providerHandleChain).toHaveLength(1)
  })
  return run.moves[0]!
}

it.each([
  ['Codex to Claude', 'codex', 'claude'],
  ['Claude to Codex', undefined, 'codex']
] as const)(
  'a new-chat bot run that moved from %s reports no partial usage',
  async (_n, from, to) => {
    const run = await limitedRun([{ agent: to }], true, { agent: from })
    run.ended.catch(() => {})
    await movedTo(run, to)
    expect(await runUsage(run.store)).toMatchObject({
      status: 'unavailable',
      provider: to,
      totalTokens: null
    })
    run.watch.dispose()
  }
)

it('a reused-chat bot run that moved from Claude to Codex reports no partial usage', async () => {
  const run = await limitedRun([{ agent: 'codex' }], true, { countsUsage: true })
  const move = await movedTo(run, 'codex')
  await rig!.settleAccepted(move, 'moved')
  await run.journal.appendItem(
    { provider: 'orca', clientMessageId: 'moved-turn' },
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW
    },
    {
      fence: run.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  const { changedAgent } = await run.ended
  expect(await runUsage(run.store, { changedAgent })).toMatchObject({
    status: 'unavailable',
    provider: 'codex',
    totalTokens: null
  })
  // A chat whose switch came with the run's own message ran all of it on Codex.
  expect(await runUsage(run.store, { changedAgent: undefined })).toMatchObject({
    status: 'known',
    totalTokens: 1000
  })
  run.watch.dispose()
})

it.each([
  ['Claude', undefined, { agent: 'claude', model: 'sonnet' }],
  ['Codex', 'codex', { agent: 'codex', model: 'gpt-5.4' }]
] as const)(
  'a new-chat bot run that moved to another %s model counts its one session',
  async (_n, agent, to) => {
    const { host, store, watch, ended, moves } = await limitedRun([to], true, { agent })
    ended.catch(() => {})
    setStructuredAgentSessionHost(host)
    const nativeId = () => store.getRecord(SESSION)!.providerHandleChain.at(-1)!.handle.nativeId
    const before = nativeId()
    await host.usageLimitContinue.tick()
    await eventually(() => expect(moves).toHaveLength(1))
    await eventually(() => expect(store.getRecord(SESSION)?.options).toEqual({ model: to.model }))
    expect(nativeId()).toBe(before)
    expect(await runUsage(store)).toMatchObject({ status: 'known', totalTokens: 1000 })
    watch.dispose()
  }
)

it('a bot run with no fallback agent and no automatic continue ends on its usage limit', async () => {
  const { watch, ended } = await limitedRun([], false)
  await expect(ended).resolves.toMatchObject({ outcome: 'failure' })
  watch.dispose()
})
