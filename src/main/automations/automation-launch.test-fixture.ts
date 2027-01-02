// What the launch withdrawal and acceptance tests share: an automation store, holds, and an agent identity's dispatcher.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { createStore } from '../persistence/persistence-test-harness'
import { expect, vi, type Mock } from 'vitest'
import type { AutomationService } from './automation-service'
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
  const { promise, resolve } = Promise.withResolvers<T>()
  let reached = false
  return {
    wait: () => {
      reached = true
      return promise
    },
    reached: () => reached,
    release: () => resolve(value)
  }
}

/** Runs one manual run into `stuck` and past `limitMs`, then lets the stuck wait finish. */
export async function failThenWake(
  service: AutomationService,
  store: Store,
  automationId: string,
  limitMs: number,
  stuck: Pick<ReturnType<typeof hold>, 'reached' | 'release'>
): Promise<AutomationRun | undefined> {
  const run = await service.runNow(automationId)
  const current = () => store.listAutomationRuns(automationId).find((entry) => entry.id === run.id)
  // `dispatching` is saved before the limit starts, with disk reads and lazy loads outside fake time between.
  await vi.waitFor(() => expect(stuck.reached()).toBe(true))
  await vi.advanceTimersByTimeAsync(limitMs + 1_000)
  const failed = current()
  stuck.release()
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
