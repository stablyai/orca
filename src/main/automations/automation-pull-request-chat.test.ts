import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { runTriggerDelivery } from '../connector-cloud/connector-triggers'
import { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import { AUTOMATION_HANDLERS } from '../../cli/automations/automations'
import { RuntimeClient } from '../../cli/runtime/client'
import type { RpcContext } from '../runtime/rpc/core'
import { AUTOMATION_METHODS } from '../runtime/rpc/methods/automations/automations'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { AutomationService } from './automation-service'
import { bot, hold, storeWith, TURN_ENDED } from './automation-launch.test-fixture'
import { createBotAutomationDispatcher, type BotAutomationSessions } from './bot-automation-launch'
import { AutomationRetryableStartError } from './launch/automation-launch'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { reservePullRequestChat } from './bot-automation-launch-facts'
import { recordOpenedPullRequest } from './automation-opened-pr-provenance'
import { resolveBotAutomationRunTarget } from './bot-run-target'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'e883bf16-5431-4ed7-b63c-9ee3363cb4b8'
const EVENT_PR = 'Example/Project#29'
const PR = EVENT_PR.toLowerCase()
const GITHUB = { repositoryId: '9007199254740993', pullRequestNumber: 29 }

async function reviewAutomation(
  kind: 'pr_opened' | 'ci_finished',
  options: {
    runsIn?: 'chat' | 'new'
    resultsTo?: 'thread' | 'none'
    subject?: string
    eventSubject?: string
    linked?: boolean
    repository?: string
    repositoryName?: string
    subjectName?: string
    github?: typeof GITHUB
    untrustedGithub?: typeof GITHUB
    timeout?: 'late-success' | 'late-error' | 'without-chat'
    failure?:
      | 'post-create'
      | 'post-create-retry'
      | 'pre-create'
      | 'lookup'
      | 'wrong-id'
      | 'wrong-workspace'
      | 'wrong-host'
  } = {}
) {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: options.runsIn ?? 'new', resultsTo: options.resultsTo ?? 'none' },
    ...EVENT_ONLY_SCHEDULE,
    on: [
      kind === 'pr_opened'
        ? {
            id: 'review-rule',
            source: 'github',
            event: kind,
            in: [options.repository ?? 'Example/Project'],
            ...(options.subject ? { subject: options.subject } : {}),
            ...((options.repository && options.repositoryName) ||
            (options.subject && options.subjectName)
              ? {
                  names: {
                    ...(options.repository && options.repositoryName
                      ? { [options.repository]: options.repositoryName }
                      : {}),
                    ...(options.subject && options.subjectName
                      ? { [options.subject]: options.subjectName }
                      : {})
                  }
                }
              : {})
          }
        : {
            id: 'review-rule',
            source: 'github',
            event: kind,
            subject: options.subject ?? 'https://github.com/example/project/pull/29'
          }
    ]
  })
  const deadline = options.timeout ? hold(undefined) : undefined
  const couldNotStart = vi.fn()
  const deliver = vi.fn(async () => ({ status: 'completed' as const }))
  const onRunNotLaunched = vi.fn()
  const send = { sessionId: SESSION, clientMessageId: 'message-1', fingerprint: 'fingerprint' }
  let durable:
    | {
        sessionId: string
        location: { workspaceId: string; executionHostId: string; workspaceKind: string }
      }
    | undefined
  const startConversation = vi.fn<BotAutomationSessions['startConversation']>(
    async (_bot, { sessionId }) => {
      if (deadline) {
        if (options.timeout !== 'without-chat' && sessionId) {
          durable = {
            sessionId,
            location: {
              workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
              executionHostId: bot.hostId,
              workspaceKind: 'folder'
            }
          }
        }
        await deadline.held
        if (options.timeout === 'late-error') {
          throw new Error('a delayed optional launch step failed')
        }
        return { ...send, sessionId: sessionId ?? SESSION }
      }
      if (options.failure === 'pre-create') {
        throw new AutomationRetryableStartError('provider unavailable before chat creation')
      }
      if (options.failure) {
        durable = {
          sessionId: options.failure === 'wrong-id' ? SESSION : (sessionId ?? SESSION),
          location: {
            workspaceId:
              options.failure === 'wrong-workspace'
                ? folderWorkspaceKey('another-folder')
                : folderWorkspaceKey(bot.folderWorkspaceId),
            executionHostId: options.failure === 'wrong-host' ? 'another-host' : bot.hostId,
            workspaceKind: 'folder'
          }
        }
        const message = 'could not hide the new chat tab'
        throw options.failure === 'post-create-retry'
          ? new AutomationRetryableStartError(message)
          : new Error(message)
      }
      return { ...send, sessionId: sessionId ?? SESSION }
    }
  )
  const readCreatedConversation = vi.fn(() => {
    if (options.failure === 'lookup') {
      throw new Error('cannot read conversation store')
    }
    return durable
  })
  const dispatcher = createBotAutomationDispatcher(
    {
      startConversation,
      readCreatedConversation,
      sendToBotChat: async () => send,
      sendToSession: async () => send,
      release: async () => {},
      sendToChat: async () => send,
      homeOf: () => 'owner'
    },
    {
      watch: async () => ({ next: async () => TURN_ENDED, dispose: () => {} }),
      deliver,
      couldNotStart
    },
    options.linked ? { adopt: () => true } : undefined
  )
  const service = new AutomationService(store, { botDispatcher: dispatcher, onRunNotLaunched })
  try {
    const delivery = ConnectorDelivery.parse({
      kind: 'trigger',
      deliveryId: 'delivery-1',
      seq: 1,
      expiresAt: Date.now() + 60_000,
      conversation: { source: 'github', externalId: 'thread-1' },
      automationId: automation.id,
      triggerId: automation.on?.[0]?.id ?? '',
      botId: bot.id,
      event: {
        key: 'delivery-1',
        subject: options.eventSubject ?? EVENT_PR,
        actorId: 'github-user',
        occurredAt: Date.now(),
        ...(options.untrustedGithub ? { openedGitHubPullRequest: options.untrustedGithub } : {}),
        ...(options.github
          ? {
              pr: {
                repoId: options.github.repositoryId,
                number: options.github.pullRequestNumber,
                headRef: 'review-fixture',
                headSha: 'a'.repeat(40)
              }
            }
          : {})
      },
      ...(options.linked ? { inThread: true as const } : {})
    })
    if (delivery.kind !== 'trigger') {
      throw new Error('expected a trigger delivery')
    }
    const tookEvent = runTriggerDelivery(
      {
        automations: [automation],
        bots: [bot],
        webhook: () => false,
        run: (id, event) => service.runForEvent(id, event)
      },
      delivery
    )
    if (deadline) {
      await vi.waitFor(() => expect(startConversation).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)
    }
    expect(await tookEvent).toBe(true)
    await vi.waitFor(() => {
      expect(store.listAutomationRuns(automation.id)[0]?.status).toBe(
        options.failure || options.timeout ? 'dispatch_failed' : 'completed'
      )
    })
    return {
      store,
      automation,
      service,
      startConversation,
      readCreatedConversation,
      couldNotStart,
      deliver,
      onRunNotLaunched,
      releaseLate: async () => {
        deadline?.release()
        await vi.advanceTimersByTimeAsync(1)
      }
    }
  } catch (error) {
    service.stop()
    throw error
  }
}

describe('PR chat run-history receipt', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-pr-chat-run-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(['late-success', 'late-error', 'without-chat'] as const)(
    'preserves only a durable PR chat on dispatch timeout (%s)',
    async (timeout) => {
      vi.useFakeTimers({
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
      })
      const fixture = await reviewAutomation('pr_opened', {
        github: GITHUB,
        repository: `github:10:${GITHUB.repositoryId}`,
        repositoryName: 'example/project',
        timeout
      })
      const {
        store,
        automation,
        service,
        startConversation,
        couldNotStart,
        deliver,
        onRunNotLaunched
      } = fixture
      try {
        const [failed] = store.listAutomationRuns(automation.id)
        const sessionId = startConversation.mock.calls[0]?.[1].sessionId
        await fixture.releaseLate()
        expect(store.listAutomationRuns(automation.id)).toEqual([failed])
        expect(failed?.status).toBe('dispatch_failed')
        expect(failed?.errorCode).toBe('chatDidNotTakeRun')
        expect(onRunNotLaunched).toHaveBeenCalledOnce()
        expect(couldNotStart).not.toHaveBeenCalled()
        expect(deliver).not.toHaveBeenCalled()
        expect(sessionId).toBeDefined()
        if (timeout === 'without-chat') {
          expect(failed?.pullRequestChat).toBeUndefined()
        } else {
          expect(failed?.pullRequestChat).toEqual({
            sessionId,
            botId: bot.id,
            pullRequest: PR,
            github: GITHUB
          })
        }
      } finally {
        await fixture.releaseLate()
        service.stop()
        vi.useRealTimers()
      }
    }
  )

  it('records stable GitHub IDs from an authenticated PR opening envelope', async () => {
    const { store, automation, service } = await reviewAutomation('pr_opened', {
      github: GITHUB,
      repository: `github:10:${GITHUB.repositoryId}`,
      repositoryName: 'example/project',
      subject: `github:20:${GITHUB.repositoryId}:29`,
      subjectName: PR
    })
    try {
      const [run] = store.listAutomationRuns(automation.id)
      expect(run?.pullRequestChat).toMatchObject({ pullRequest: PR, github: GITHUB })
      expect(run?.pullRequestChat?.github).toEqual(GITHUB)
      expect(run?.event).not.toHaveProperty('pr')
      expect(run?.event).not.toHaveProperty('openedGitHubPullRequest')
      if (!run?.event || !automation.bot) {
        throw new Error('expected a bot event run')
      }
      const target = resolveBotAutomationRunTarget(store, automation.bot)
      if (!target.ok) {
        throw new Error('expected a valid bot target')
      }
      const repeat = reservePullRequestChat(automation, run, target)
      expect(repeat).toMatchObject({ pullRequest: PR })
      expect(repeat).not.toHaveProperty('github')
      recordOpenedPullRequest(run.event, GITHUB)
      expect(reservePullRequestChat(automation, structuredClone(run), target)).not.toHaveProperty(
        'github'
      )
      const folded = { ...run, eventKeys: ['an-earlier-event'] }
      const foldedReceipt = reservePullRequestChat(automation, folded, target)
      expect(foldedReceipt).toMatchObject({ pullRequest: PR })
      expect(foldedReceipt).not.toHaveProperty('github')
    } finally {
      service.stop()
    }
  })

  const legacyCases = [
    {
      name: 'an older delivery containing only the textual subject',
      options: {}
    },
    {
      name: 'a PR number different from the opening envelope',
      options: { github: { ...GITHUB, pullRequestNumber: 30 } }
    },
    {
      name: 'a noncanonical repository ID',
      options: { github: { ...GITHUB, repositoryId: '01234' } }
    },
    {
      name: 'a stale repository ref with an unchanged label',
      options: {
        github: GITHUB,
        repository: 'github:10:888',
        repositoryName: 'example/project'
      }
    },
    {
      name: 'a stale PR ref with an unchanged label',
      options: {
        github: GITHUB,
        subject: `github:20:${GITHUB.repositoryId}:30`,
        subjectName: PR
      }
    },
    {
      name: 'an unrecognized field outside the connector PR envelope',
      options: { untrustedGithub: GITHUB }
    }
  ]
  it.each(legacyCases)('retains a text-only receipt for $name', async ({ options }) => {
    const { store, automation, service } = await reviewAutomation('pr_opened', options)
    try {
      const [run] = store.listAutomationRuns(automation.id)
      expect(run?.pullRequestChat).toMatchObject({ pullRequest: PR })
      expect(run?.pullRequestChat).not.toHaveProperty('github')
      expect(run?.event).not.toHaveProperty('openedGitHubPullRequest')
    } finally {
      service.stop()
    }
  })

  it.each([
    { kind: 'pr_opened', github: GITHUB, expected: GITHUB },
    { kind: 'ci_finished', github: GITHUB, expected: undefined }
  ] as const)(
    'records a newly created private chat for a live $kind rule',
    async ({ kind, github, expected }) => {
      const { store, automation, service, startConversation } = await reviewAutomation(kind, {
        github
      })
      try {
        expect(startConversation).toHaveBeenCalledTimes(1)
        const [actual] = store.listAutomationRuns(automation.id)
        const sessionId = startConversation.mock.calls[0]?.[1].sessionId ?? SESSION
        expect(actual?.pullRequestChat).toEqual({
          pullRequest: PR,
          botId: bot.id,
          sessionId,
          ...(expected ? { github: expected } : {})
        })
        const runsRpc = AUTOMATION_METHODS.find((method) => method.name === 'automation.runs')!
        const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the completed rows only require history paging; no terminal is active.
        const ctx = {
          runtime: {
            listAutomationRunsPage: (id: string, _owner: unknown, limit: number, cursor?: string) =>
              store.listAutomationRunsPage(id, limit, cursor)
          }
        } as unknown as RpcContext
        vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
          expect(method).toBe('automation.runs')
          return {
            id: 'fixture',
            ok: true,
            _meta: { runtimeId: 'fixture' },
            result: await runsRpc.handler(runsRpc.params.parse(params), ctx)
          }
        })
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        await AUTOMATION_HANDLERS['automations runs']({
          flags: new Map([
            ['id', automation.id],
            ['limit', '1']
          ]),
          client,
          cwd: '/unused',
          json: true
        })
        expect(JSON.parse(log.mock.calls.at(-1)?.[0])).toMatchObject({
          result: { runs: [{ pullRequestChat: actual?.pullRequestChat }] }
        })
        log.mockRestore()
        const replay = await service.runNow(automation.id)
        await vi.waitFor(() => {
          expect(
            store.listAutomationRuns(automation.id).find(({ id }) => id === replay.id)?.status
          ).toBe('completed')
        })
        const replayed = store.listAutomationRuns(automation.id).find(({ id }) => id === replay.id)
        expect(replayed).not.toHaveProperty('pullRequestChat')
        expect(replayed?.event).not.toHaveProperty('openedGitHubPullRequest')
        if (actual) {
          const later = store.updateAutomationRun({
            runId: actual.id,
            status: 'completed',
            chatSessionId: sessionId,
            pullRequestChat: {
              pullRequest: 'example/project#30',
              botId: bot.id,
              sessionId,
              github: { repositoryId: '888', pullRequestNumber: 30 }
            }
          })
          expect(later.pullRequestChat).toEqual(actual.pullRequestChat)
        }
        // The test bot and folder are fixtures, not durable profile records.
        const originalTarget = automation.bot
          ? resolveBotAutomationRunTarget(store, automation.bot)
          : undefined
        service.stop()
        await closeTestStores()
        const reopenedStore = createStore()
        const reopened = reopenedStore
          .listAutomationRuns(automation.id)
          .find(({ id }) => id === actual?.id)
        expect(reopened).toHaveProperty('pullRequestChat', actual?.pullRequestChat)
        if (expected) {
          if (!reopened || !originalTarget?.ok) {
            throw new Error('expected the reopened run and its fixture target')
          }
          // Loading durable history is not an authenticated connector delivery.
          const retry = reservePullRequestChat(
            automation,
            { ...reopened, status: 'pending' },
            originalTarget
          )
          expect(retry).toMatchObject({ pullRequest: PR })
          expect(retry).not.toHaveProperty('github')
        }
      } finally {
        service.stop()
      }
    }
  )

  it.each(['post-create', 'post-create-retry'] as const)(
    'records the exact committed chat when a %s step fails',
    async (failure) => {
      const { store, automation, service, startConversation, readCreatedConversation } =
        await reviewAutomation('ci_finished', { failure })
      try {
        const [failed] = store.listAutomationRuns(automation.id)
        expect(failed).toHaveProperty('pullRequestChat')
        const sessionId = startConversation.mock.calls[0]?.[1].sessionId
        expect(sessionId).toMatch(/^[0-9a-f-]{36}$/)
        expect(sessionId).not.toBe(SESSION)
        expect(readCreatedConversation).toHaveBeenCalledExactlyOnceWith(sessionId)
        const receipt = { pullRequest: PR, botId: bot.id, sessionId }
        expect(failed).toMatchObject({
          status: 'dispatch_failed',
          error: 'could not hide the new chat tab',
          chatSessionId: sessionId,
          pullRequestChat: receipt,
          ...(failure === 'post-create-retry'
            ? { notStarted: true, retryableStartFailure: true }
            : {})
        })
        service.stop()
        await closeTestStores()
        expect(
          createStore()
            .listAutomationRuns(automation.id)
            .find(({ id }) => id === failed?.id)
        ).toHaveProperty('pullRequestChat', receipt)
      } finally {
        service.stop()
      }
    }
  )

  it.each(['pre-create', 'lookup', 'wrong-id', 'wrong-workspace', 'wrong-host'] as const)(
    'keeps the original %s failure without a committed receipt',
    async (failure) => {
      const { store, automation, service, startConversation, readCreatedConversation } =
        await reviewAutomation('ci_finished', { failure })
      try {
        const sessionId = startConversation.mock.calls[0]?.[1].sessionId
        expect(readCreatedConversation).toHaveBeenCalledExactlyOnceWith(sessionId)
        const failed = store.listAutomationRuns(automation.id)[0]
        expect(failed).not.toHaveProperty('pullRequestChat')
        expect(failed?.chatSessionId).toBeNull()
        if (failure === 'pre-create') {
          expect(failed).toMatchObject({
            error: 'provider unavailable before chat creation',
            notStarted: true,
            retryableStartFailure: true
          })
        } else {
          expect(failed?.error).toBe('could not hide the new chat tab')
        }
      } finally {
        service.stop()
      }
    }
  )

  it('does not attribute an in-flight delivery after the rule moved to another repository', async () => {
    const { store, automation, service } = await reviewAutomation('pr_opened', {
      repository: 'other/project'
    })
    try {
      expect(store.listAutomationRuns(automation.id)[0]).not.toHaveProperty('pullRequestChat')
    } finally {
      service.stop()
    }
  })

  it.each([
    { runsIn: 'chat' },
    { resultsTo: 'thread', linked: true },
    { subject: 'example/project#30' },
    { eventSubject: 'example/project' }
  ] as const)('does not issue a receipt for %j', async (options) => {
    const { store, automation, service } = await reviewAutomation('ci_finished', options)
    try {
      expect(store.listAutomationRuns(automation.id)[0]).not.toHaveProperty('pullRequestChat')
    } finally {
      service.stop()
    }
  })
})
