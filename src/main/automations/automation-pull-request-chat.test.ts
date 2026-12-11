import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { runTriggerDelivery } from '../connector-cloud/connector-triggers'
import { AUTOMATION_HANDLERS } from '../../cli/automations/automations'
import { RuntimeClient } from '../../cli/runtime/client'
import type { RpcContext } from '../runtime/rpc/core'
import { AUTOMATION_METHODS } from '../runtime/rpc/methods/automations/automations'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { AutomationService } from './automation-service'
import { bot, storeWith, TURN_ENDED } from './automation-launch.test-fixture'
import { createBotAutomationDispatcher } from './bot-automation-launch'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'e883bf16-5431-4ed7-b63c-9ee3363cb4b8'
const EVENT_PR = 'Example/Project#29'
const PR = EVENT_PR.toLowerCase()

async function reviewAutomation(
  kind: 'pr_opened' | 'ci_finished',
  options: {
    runsIn?: 'chat' | 'new'
    resultsTo?: 'thread' | 'none'
    subject?: string
    eventSubject?: string
    linked?: boolean
    repository?: string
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
            in: [options.repository ?? 'Example/Project']
          }
        : {
            id: 'review-rule',
            source: 'github',
            event: kind,
            subject: options.subject ?? 'https://github.com/example/project/pull/29'
          }
    ]
  })
  const send = { sessionId: SESSION, clientMessageId: 'message-1', fingerprint: 'fingerprint' }
  const startConversation = vi.fn(async () => send)
  const dispatcher = createBotAutomationDispatcher(
    {
      startConversation,
      sendToBotChat: async () => send,
      sendToSession: async () => send,
      release: async () => {},
      sendToChat: async () => send,
      homeOf: () => 'owner'
    },
    {
      watch: async () => ({ next: async () => TURN_ENDED, dispose: () => {} }),
      deliver: async () => ({ status: 'completed' }),
      couldNotStart: () => {}
    },
    options.linked ? { adopt: () => true } : undefined
  )
  const service = new AutomationService(store, { botDispatcher: dispatcher })
  try {
    const tookEvent = await runTriggerDelivery(
      {
        automations: [automation],
        bots: [bot],
        webhook: () => false,
        run: (id, event) => service.runForEvent(id, event)
      },
      {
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
          occurredAt: Date.now()
        },
        ...(options.linked ? { inThread: true as const } : {})
      }
    )
    expect(tookEvent).toBe(true)
    await vi.waitFor(() => {
      expect(store.listAutomationRuns(automation.id)[0]?.status).toBe('completed')
    })
    return { store, automation, service, startConversation }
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
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(['pr_opened', 'ci_finished'] as const)(
    'records a newly created private chat for a live %s rule',
    async (kind) => {
      const { store, automation, service, startConversation } = await reviewAutomation(kind)
      try {
        expect(startConversation).toHaveBeenCalledTimes(1)
        const [actual] = store.listAutomationRuns(automation.id)
        expect(actual?.pullRequestChat).toEqual({
          pullRequest: PR,
          botId: bot.id,
          sessionId: SESSION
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
        expect(
          store.listAutomationRuns(automation.id).find(({ id }) => id === replay.id)
        ).not.toHaveProperty('pullRequestChat')
        if (actual) {
          const later = store.updateAutomationRun({
            runId: actual.id,
            status: 'completed',
            chatSessionId: SESSION,
            pullRequestChat: {
              pullRequest: 'example/project#30',
              botId: bot.id,
              sessionId: SESSION
            }
          })
          expect(later.pullRequestChat).toEqual(actual.pullRequestChat)
        }
        service.stop()
        await closeTestStores()
        expect(
          createStore()
            .listAutomationRuns(automation.id)
            .find(({ id }) => id === actual?.id)
        ).toHaveProperty('pullRequestChat', actual?.pullRequestChat)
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
