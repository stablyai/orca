import type { openRunJournal } from '../bots/runs/bot-run-background-work.test-fixture'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { clearChat } from './observation/limited-chat-run.test-fixture'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  continueStructuredAgentSessionsAtLaunch,
  StructuredAgentSessionLaunchContinuationOnce,
  structuredAgentSessionLaunchContinuationDeps
} from '../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_THREAD as threadId,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
// What the launch withdrawal and acceptance tests share: an automation store, holds, and an agent identity's dispatcher.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { createStore } from '../persistence/persistence-test-harness'
import { expect, vi, type Mock } from 'vitest'
import { AutomationService } from './automation-service'
import { createBotAutomationDispatcher, type BotRunResults } from './bot-automation-launch'
import { botAutomationSessions } from '../bots/runs/bot-automation-sessions'
import type { botChatSessions } from '../bots/chats/bot-chat-session'
import { sendBotGroupAutomationRun } from '../bots/groups/bot-group-automation-run'
import type { BotGroupRuntime } from '../bots/groups/bot-group-runtime'
import type { BotTurnEnd, BotTurnWatch } from '../bots/runs/bot-run-turn-watch'
import type { AutomationBotLauncher } from './launch/automation-launch'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Store } from '../persistence/loading-store/store'

export const bot = makeTestBot({ folderWorkspaceId: 'f1', chatSessionId: 'home-chat' })
export const AGENT_HOME: FolderWorkspace = {
  id: 'f1',
  projectGroupId: 'g1',
  name: 'Reviewer',
  folderPath: '/agent-home',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}
export const TURN_ENDED: BotTurnEnd = { outcome: 'success', message: 'Done' }

export async function storeWith(input: Partial<AutomationCreateInput> = {}) {
  const store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  const automation = store.createAutomation({
    name: 'Every half hour',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '*/30 * * * *',
    dtstart: new Date('2026-11-01T00:00:00Z').getTime(),
    ...input
  })
  vi.spyOn(store, 'getBots').mockReturnValue([bot])
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([AGENT_HOME])
  return { store, automation }
}

/** Something a launch path awaits, released by the test after the run already failed. */
export function hold<T>(value: T) {
  let release!: () => void
  const held = new Promise<T>((resolve) => (release = () => resolve(value)))
  return { held, release: () => release() }
}

/** Runs one manual run past `limitMs`, then lets the stuck wait finish. */
export async function failThenWake(
  service: AutomationService,
  store: Store,
  automationId: string,
  limitMs: number,
  wake: () => void
): Promise<AutomationRun | undefined> {
  const run = await service.runNow(automationId)
  const current = () => store.listAutomationRuns(automationId).find((entry) => entry.id === run.id)
  // The dispatch module loads lazily, outside fake time.
  await vi.waitFor(() => expect(current()?.status).toBe('dispatching'))
  await vi.advanceTimersByTimeAsync(limitMs + 1_000)
  const failed = current()
  wake()
  await vi.advanceTimersByTimeAsync(5_000)
  return failed
}

export function agentIdentityDispatcher(
  chats: ReturnType<typeof botChatSessions>,
  groups?: BotGroupRuntime
): {
  dispatcher: AutomationBotLauncher
  results: {
    watch: () => Promise<BotTurnWatch>
    deliver: Mock<BotRunResults['deliver']>
    couldNotStart: Mock<() => void>
  }
} {
  const sessions = {
    ...botAutomationSessions({
      chats,
      chatTakingMail: async () => null,
      startSession: async () => 'unused',
      homeOf: () => 'owner',
      sendToGroupRoom: (owner, sessionId, text, run) => {
        if (!groups) {
          throw new Error('no group rooms here')
        }
        return sendBotGroupAutomationRun(groups, owner, sessionId, text, run)
      }
    }),
    release: async () => {}
  }
  const results = {
    watch: async (): Promise<BotTurnWatch> => ({ next: async () => TURN_ENDED, dispose: () => {} }),
    deliver: vi.fn<BotRunResults['deliver']>(async () => ({ status: 'completed' })),
    couldNotStart: vi.fn()
  }
  return {
    dispatcher: createBotAutomationDispatcher(
      sessions,
      results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    ),
    results
  }
}

/** A reused chat whose host admits the prompt once `journal` frees, in the host's order: the queued
 *  mutation's check, the journal's own work, the check inside the admission write, its commit. */
export function reusedChatHost(journal: Promise<unknown>, afterCommit: Promise<unknown>) {
  const committed: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
  const host = {
    send: async (
      _caller: unknown,
      params: { beforeRun?: () => void; admitting?: () => void; admitted?: () => void }
    ) => {
      params.beforeRun?.()
      await journal
      params.admitting?.()
      committed.push('prompt')
      params.admitted?.()
      await afterCommit
      return { ok: true }
    },
    reads: { revealSession: () => new Promise(() => {}) }
  } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
  setStructuredAgentSessionHost(host)
  return committed
}

export async function reusedChatService(locked = false) {
  const { store, automation } = await storeWith({
    launchSetupPatch: { surface: 'chat' },
    reuseSession: true
  })
  const previous: AutomationRun = {
    ...store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:00:00Z'),
      'scheduled'
    ),
    sessionKind: 'chat',
    chatSessionId: 'chat-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse reads only these before its send
  const runtime = {
    parts: {
      catalog: {
        resolveManagedTerminalWorkspaceTarget: async () => ({
          scope: { type: 'worktree', id: 'r1::wt1' },
          managedWorktree: { id: 'r1::wt1' }
        })
      },
      host: {
        openAgentSessionRecordStore: async () => ({
          readOnly: false,
          selectWritableRecord: () => ({ kind: locked ? 'unreadable' : 'writable' }),
          chatMove: () => (locked ? { state: 'locked' } : undefined),
          isSessionUnreadable: () => false,
          getConversation: () => ({
            provider: 'claude',
            location: { workspaceId: 'r1::wt1' },
            currentFence: 1
          })
        })
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  } as unknown as OrcaRuntimeService
  const service = new AutomationService(store, {
    terminalLauncher: {
      launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'unused' }),
      available: () => true
    },
    chatDispatcher: (request) =>
      launchAutomationChatAgent(runtime, { ...request, runs: [previous] })
  })
  return { store, automation, service }
}

export function holdBotRunRead(
  reads: ReturnType<typeof openRunJournal>['reads'],
  release: Promise<void>
): Promise<void> {
  const read = reads.operationWindow
  const captured = Promise.withResolvers<void>()
  vi.spyOn(reads, 'operationWindow').mockImplementationOnce(async (...args) => {
    const result = await read(...args)
    captured.resolve()
    await release
    return result
  })
  return captured.promise
}

export async function restartBotRun(
  mode: string,
  startRuns: (
    rig: QueuedMessageTestRig,
    once: boolean
  ) => Promise<{
    startRun: () => Promise<() => AutomationRun>
    startEvent: () => Promise<AutomationRun | null>
    runs: () => ReturnType<Store['listAutomationRuns']>
    first: AutomationService
    second: AutomationService
    firstPost: PromiseWithResolvers<boolean>
    cleanup: () => void
    hasWait: () => boolean
    posted: string[]
    alerts: string[]
  }>
) {
  vi.setSystemTime(HOST_TEST_NOW)
  const gate = Promise.withResolvers<void>()
  const launchAnswered = Promise.withResolvers<void>()
  const launchPass = new StructuredAgentSessionLaunchContinuationOnce()
  let account = 'first'
  let clock = HOST_TEST_NOW + 100
  const rig = await createQueuedMessageTestRig({
    sessionId: 'home-chat',
    now: () => clock,
    usageLimitAutoContinue: {
      accountWitness: () => account,
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    recoveryCapsule: true,
    restartable: true,
    accountKey: () => account,
    hostDeps: { restartContinued: (id) => launchPass.doneWith(id ?? 'home-chat') }
  })
  const f = await startRuns(rig, mode === 'event')
  const sessionId = 'home-chat'
  const append = async (turnId: string, id: string, done = false) => {
    const identity = codexTurnLifecycleIdentity(sessionId, turnId)
    const fence = rig.store.requireWritableRecord(sessionId).lease.runtimeFence
    if (done) {
      await rig
        .journal()
        .appendItem(
          { provider: 'codex', threadId, turnId, ordinal: 1 },
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'All clear.' }] },
          { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) } }
        )
    }
    await rig.journal().appendItem(
      identity,
      {
        kind: 'turn',
        turnId,
        userItemId: agentJournalSubmissionKey(id),
        startedAt: HOST_TEST_NOW,
        ...(done
          ? {
              state: 'completed' as const,
              outcome: 'success' as const,
              completedAt: HOST_TEST_NOW
            }
          : { state: 'running' as const })
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig.host.collaboratorsForTests().clientDelivery.publishJournal(sessionId, rig.journal())
  }
  const cleanup = async () => {
    gate.resolve()
    f.cleanup()
    await rig.dispose()
  }
  try {
    await rig.store.setSessionTabVisibility(sessionId, true)
    const success = ['accepted', 'twice', 'event', 'limit', 'slow-other'].includes(mode)
    const saved =
      mode === 'event'
        ? await f.startEvent().then((run) => () => f.runs().find((s) => s.id === run?.id)!)
        : await f.startRun()
    await vi.waitFor(() => expect(rig.dispatch.mock.calls.length).toBe(1))
    const id = rig.dispatch.mock.calls[0][0].clientMessageId
    await append('turn-cut', id)
    await rig.settleAccepted(id, 'cut')
    f.first.stop()
    if (mode === 'stopped') {
      expect(await rig.stop()).toMatchObject({ ok: true })
      await rig
        .journal()
        .settleTakenStop(
          'turn-cut',
          rig.store.requireWritableRecord(sessionId).lease.runtimeFence,
          clock
        )
    }
    await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
    await rig.crashRestartHostFromDisk()
    account = 'second'
    expect(await rig.restartOffers()).toHaveLength(mode === 'stopped' ? 0 : 1)
    await rig.host.conversation(sessionId)
    const cut = await rig.journal().reads.namedTurn('turn-cut')
    const cutItemId = cut.scope!.turnItemId
    expect((await rig.journal().reads.item(cutItemId))?.body).toMatchObject({
      state: 'interrupted'
    })
    f.firstPost.resolve(true)
    if (mode === 'twice') {
      rig.dispatch.mockImplementationOnce(async ({ clientMessageId }) => {
        await append('middle', clientMessageId)
        return {
          state: 'accepted',
          providerIdentity: { provider: 'codex', threadId, turnId: 'middle', ordinal: 0 }
        }
      })
      const prior = await continueStructuredAgentSessionsAtLaunch({
        ...structuredAgentSessionLaunchContinuationDeps(rig.host, () => true)!,
        startedAt: 0,
        keptRunning: async () => new Set(),
        previousRunStartedAt: async () => undefined
      })
      expect(prior.continued.has(sessionId)).toBe(true)
      await rig.host.flushAllStreamedEvents({ trigger: 'update' })
      await rig.crashRestartHostFromDisk()
      await rig.host.conversation(sessionId)
    }
    const fence = () => rig.store.requireWritableRecord(sessionId).lease.runtimeFence
    if (mode === 'clear') {
      await clearChat({ rig, fence })
    }
    f.second.start()
    rig.dispatch.mockImplementationOnce(async ({ clientMessageId }) => {
      if (mode === 'refused' || mode === 'slow-refused') {
        return {
          state: 'rejected',
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerRejected', {
              detail: { text: 'refused', audience: 'person' }
            }),
            { surface: 'rejection' }
          )
        }
      }
      await (mode === 'limit'
        ? appendUsageLimitedTurn(rig.journal(), {
            name: 'limited',
            userItemId: agentJournalSubmissionKey(clientMessageId),
            at: clock,
            resetsAt: clock + 3600000,
            fence: fence()
          })
        : append('next', clientMessageId))
      return {
        state: 'accepted',
        providerIdentity: { provider: 'codex', threadId, turnId: 'next', ordinal: 0 }
      }
    })
    const deps = structuredAgentSessionLaunchContinuationDeps(rig.host, () => mode !== 'off')!
    launchPass.start({
      ...deps,
      restartResume: {
        ...deps.restartResume,
        continueAfterRestart: async (...args) => {
          const result = await deps.restartResume.continueAfterRestart(...args)
          launchAnswered.resolve()
          if (mode === 'slow-other' || mode === 'slow-refused') {
            await gate.promise
          }
          return result
        }
      },
      startedAt: 0,
      keptRunning: async () => new Set(),
      previousRunStartedAt: async () => undefined
    })

    if (success) {
      await launchAnswered.promise
      if (mode !== 'slow-other') {
        expect((await launchPass.done).continued.has(sessionId)).toBe(true)
      }
      await vi.waitFor(() => expect(rig.dispatch.mock.calls.length).toBeGreaterThan(1))
      if (mode !== 'twice') {
        expect((await rig.journal().reads.turnContinuation([cutItemId]))?.dispatchState).toBe(
          'accepted'
        )
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().status).toBe('dispatched')
      if (mode === 'limit') {
        await rig.host.usageLimitContinue.tick()
        clock += 3700000
        await rig.host.usageLimitContinue.tick()
        await vi.waitFor(() => expect(rig.dispatch.mock.calls.length).toBe(3), { timeout: 2500 })
        await rig.settleAccepted(rig.dispatch.mock.calls.at(-1)![0].clientMessageId, 'last')
      }
      await append(
        mode === 'limit' ? 'turn-last' : 'next',
        rig.dispatch.mock.calls.at(-1)![0].clientMessageId,
        true
      )
    }
    return { f, saved, success, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}
