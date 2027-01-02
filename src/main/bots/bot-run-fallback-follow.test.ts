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
import type { ClaudeUsagePersistedState, ClaudeUsageSession } from '../claude-usage/types'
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
      resolveSwitchAccountHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: '/private-fixture/claude'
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

/** What a finished run in a new chat reports when Claude logged 1,000 tokens in its last session. */
async function newChatRunUsage(store: QueuedMessageTestRig['store']) {
  const at = new Date(NOW).toISOString()
  const tokens = {
    inputTokens: 900,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: 0
  }
  const session: ClaudeUsageSession = {
    sessionId: store.getRecord(SESSION)!.providerHandleChain.at(-1)!.handle.nativeId,
    firstTimestamp: at,
    lastTimestamp: at,
    model: 'claude-sonnet-4-5',
    lastCwd: null,
    lastGitBranch: null,
    primaryWorktreeId: 'ws-1',
    primaryRepoId: null,
    turnCount: 1,
    totalInputTokens: 900,
    totalOutputTokens: 100,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalCacheWrite1hTokens: 0,
    locationBreakdown: [
      {
        locationKey: 'ws-1',
        projectLabel: 'p',
        repoId: null,
        worktreeId: 'ws-1',
        turnCount: 1,
        ...tokens
      }
    ]
  }
  const state: ClaudeUsagePersistedState = {
    schemaVersion: 7,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [session],
    dailyAggregates: [],
    scanState: {
      enabled: true,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
  const run = makeAutomationRun({ status: 'completed', chatSessionId: SESSION, startedAt: NOW })
  const bot = { botId: 'bot-1', runsIn: 'new' as const, resultsTo: 'none' as const }
  const written = await writeAutomationRunUsage(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage write calls only listAutomations on store and updateRun on runs.
    {
      store: { listAutomations: () => [makeAutomation({ bot })] },
      runs: {
        updateRun: async ({ usage }: { usage: AutomationRun['usage'] }) => ({ ...run, usage })
      },
      run,
      claudeUsage: {
        getAutomationRunUsage: (input: AutomationUsageInput) =>
          resolveAutomationRunUsage(
            // The rig's clock is not the real one the collector reads.
            { ...input, completedAt: NOW },
            {
              getState: () => state,
              refresh: async () => ({ lastScanError: null }),
              isScanning: () => false
            },
            { retryDelaysMs: [] }
          )
      },
      codexUsage: null
    } as unknown as Parameters<typeof writeAutomationRunUsage>[0]
  )
  return written.usage
}

it('a new-chat bot run that moved from Codex to Claude reports no partial Claude usage', async () => {
  const { host, store, watch, ended, moves } = await limitedRun(
    [{ agent: 'claude', model: 'sonnet' }],
    true,
    { agent: 'codex' }
  )
  ended.catch(() => {})
  setStructuredAgentSessionHost(host)
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  await eventually(() => {
    expect(store.getRecord(SESSION)?.provider).toBe('claude')
    expect(store.getRecord(SESSION)?.providerHandleChain).toHaveLength(1)
  })
  expect(await newChatRunUsage(store)).toMatchObject({
    status: 'unavailable',
    provider: 'claude',
    totalTokens: null
  })
  watch.dispose()
})

it('a new-chat bot run that moved to another Claude model counts its one Claude session', async () => {
  const { host, store, watch, ended, moves } = await limitedRun([
    { agent: 'claude', model: 'sonnet' }
  ])
  ended.catch(() => {})
  setStructuredAgentSessionHost(host)
  const nativeId = () => store.getRecord(SESSION)!.providerHandleChain.at(-1)!.handle.nativeId
  const before = nativeId()
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  await eventually(() => expect(store.getRecord(SESSION)?.options).toEqual({ model: 'sonnet' }))
  expect(nativeId()).toBe(before)
  expect(await newChatRunUsage(store)).toMatchObject({ status: 'known', totalTokens: 1000 })
  watch.dispose()
})

it('a bot run with no fallback agent and no automatic continue ends on its usage limit', async () => {
  const { watch, ended } = await limitedRun([], false)
  await expect(ended).resolves.toMatchObject({ outcome: 'failure' })
  watch.dispose()
})
