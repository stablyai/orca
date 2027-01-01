import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import { chatPaneKey as structuredAgentSessionStatusPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../core/bot.test-fixture'
import { readBotActivity, type BotActivityHost } from '../work/bot-activity-host'
import { botShareActivityHost } from './bot-share-activity'

const bot = makeTestBot({
  id: 'bot-shared',
  folderWorkspaceId: 'home',
  chatSessionId: 'owners-home'
})
const chats = { alice: 'alices-chat', bob: 'bobs-chat', owner: 'owners-chat' }
// One of the owner's automation's chats, whose run the saved history dropped; it has no tab.
const ownersRunChat = 'owners-run-chat'

/** A worker each chat started, as the host's status rows carry them. */
function workerRow(chat: string): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a row.
  return {
    paneKey: `pane-${chat}`,
    receivedAt: 1,
    state: 'working',
    stateStartedAt: 1,
    prompt: '',
    connectionId: null,
    orchestration: {
      taskId: `task-${chat}`,
      dispatchId: `dispatch-${chat}`,
      dispatchStatus: 'dispatched',
      taskTitle: `${chat} task`,
      parentPaneKey: structuredAgentSessionStatusPaneKey(chat)
    }
  } as unknown as AgentStatusIpcPayload
}

// The owner's host: every chat open as a tab, a thread, an automation and its Up next.
const ownersHost: BotActivityHost = {
  bots: () => [bot],
  externalConversations: () => [],
  chatTabs: async () => Object.values(chats).map((sessionId) => ({ sessionId, title: sessionId })),
  statusRows: () => [...Object.values(chats), ownersRunChat].map(workerRow),
  automations: () => [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity lists an automation by these fields.
    {
      id: 'auto-1',
      name: 'Nightly',
      enabled: true,
      workspaceId: folderWorkspaceKey('home')
    } as unknown as Automation
  ],
  automationRuns: () => new Map(),
  automationChats: () => new Map([[ownersRunChat, 'Nightly']]),
  recordedWorkers: async () => [],
  upNext: () => ({ state: { running: false, seenAt: 0 }, items: [] })
}

describe('a teammate’s Activity on the shared bot', () => {
  it('shows only the work their own chats started, none of the owner’s or another teammate’s', async () => {
    const owners = await readBotActivity(ownersHost, bot.id)
    expect(owners.workers.map((row) => row.title).sort()).toEqual([
      'alices-chat task',
      'bobs-chat task',
      'owners-chat task',
      'owners-run-chat task'
    ])
    expect(owners.automations).toHaveLength(1)
    expect(owners.upNext).toBeDefined()

    const alices = await readBotActivity(
      botShareActivityHost(ownersHost, bot, [{ sessionId: chats.alice, title: 'Mine' }], []),
      bot.id
    )
    expect(alices.workers.map((row) => row.title)).toEqual(['alices-chat task'])
    expect(alices.completed).toEqual([])
    expect(alices.automations).toEqual([])
    expect(alices.waits).toEqual([])
    expect(alices.upNext).toBeUndefined()
  })
})

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 5, 15, 12)

/** A settled worker of the owner's chat, started and ended this many hours ago. */
function settled(id: string, startedAgo: number, settledAgo: number): OrchestrationSessionWorker {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a worker.
  return {
    dispatchId: id,
    title: id,
    state: 'completed',
    worktreeId: null,
    paneKey: null,
    startedAt: NOW - startedAgo * HOUR,
    settledAt: NOW - settledAgo * HOUR
  } as unknown as OrchestrationSessionWorker
}

describe('a bot’s last 24 hours', () => {
  it('counts and orders work by when it ended, before the Completed list is cut', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const workers = [
      // Started before the window, ended inside it: the newest result of all.
      settled('long', 25, 0.5),
      ...Array.from({ length: 22 }, (_, index) => settled(`w${index}`, 3, 2)),
      settled('old', 40, 30)
    ]
    const run = (id: string, status: AutomationRun['status']): AutomationRun =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a run.
      ({
        id,
        automationId: 'auto-1',
        status,
        createdAt: NOW - HOUR
      }) as unknown as AutomationRun
    const activity = await readBotActivity(
      {
        ...ownersHost,
        statusRows: () => [],
        automationChats: undefined,
        automationRuns: () =>
          new Map([
            ['auto-1', [run('skipped', 'skipped_precheck'), run('broke', 'dispatch_failed')]]
          ]),
        recordedWorkers: async () =>
          workers.map((worker) => ({
            worker,
            creatorSessionId: chats.owner,
            creatorPaneKey: null
          }))
      },
      bot.id
    )
    expect(activity.completed[0]?.key).toBe('worker:long')
    expect(activity.daily).toMatchObject({
      partial: true,
      done: 23,
      failed: 1,
      byAutomation: { 'auto-1': { done: 0, failed: 1 } }
    })
    vi.useRealTimers()
  })

  it('leaves work that finishes after readAt out of the daily totals', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const activity = await readBotActivity(
      {
        ...ownersHost,
        statusRows: () => [],
        automationRuns: () => new Map(),
        recordedWorkers: async () => [
          {
            worker: settled('after-read', 1, -0.001),
            creatorSessionId: chats.owner,
            creatorPaneKey: null
          }
        ]
      },
      bot.id
    )
    expect(activity.daily).toMatchObject({ done: 0, failed: 0 })
    vi.useRealTimers()
  })
})

describe('a frequent automation’s last 24 hours', () => {
  it('marks the counts as a floor when its full run history fits inside the window', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    // The host keeps 100 runs per automation, so older ones from today are already gone.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a run.
    const runs = Array.from({ length: 100 }, (_, index) => ({
      id: `r${index}`,
      automationId: 'auto-1',
      status: 'completed',
      createdAt: NOW - index * 60_000
    })) as unknown as AutomationRun[]
    const activity = await readBotActivity(
      { ...ownersHost, statusRows: () => [], automationRuns: () => new Map([['auto-1', runs]]) },
      bot.id
    )
    expect(activity.daily).toMatchObject({ done: 100, partial: true })
    vi.useRealTimers()
  })

  it('still marks the floor when old protected runs hold some of the history’s places', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    // Five runs still open from three days ago leave 95 places for finished ones, all from today.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a run.
    const runs = Array.from({ length: 100 }, (_, index) => ({
      id: `r${index}`,
      automationId: 'auto-1',
      status: index < 5 ? 'dispatched' : 'completed',
      createdAt: index < 5 ? NOW - 72 * HOUR : NOW - index * 60_000
    })) as unknown as AutomationRun[]
    const activity = await readBotActivity(
      { ...ownersHost, statusRows: () => [], automationRuns: () => new Map([['auto-1', runs]]) },
      bot.id
    )
    expect(activity.daily).toMatchObject({ done: 95, partial: true })
    vi.useRealTimers()
  })
})
