import { expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LOOK_AROUND_DEFAULTS } from '../../shared/bots/look-around/bot-look-around'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { watchContinuedLooks } from './bot-look-around-continued'
import { supersededLimitedLooks } from './bot-look-around-failures'
import { BotLookAroundRunner } from './bot-look-around-runner'
import {
  beginRun,
  EMPTY_BOT_LOOK,
  endRun,
  suggest,
  type BotLookState
} from './bot-look-around-state'
import { BotLookAroundStore } from './bot-look-around-store'

const LIMITED = { resetsAt: 9_999 }

function watch(runs: BotLookState['runs']) {
  let state: BotLookState = { ...EMPTY_BOT_LOOK, runs }
  let emit: (event: AgentSessionTurnCompletionEvent) => void = () => {}
  const settled: string[] = []
  watchContinuedLooks(
    {
      subscribeTurnCompletions: (subscriber) => {
        emit = subscriber.emit
        return () => {}
      }
    },
    {
      botOfLook: (sessionId) => (runs.some((run) => run.sessionId === sessionId) ? 'bot' : null),
      update: (_botId, change) => {
        const next = change(state)
        state = next.state
        return next.result
      }
    },
    () => 100,
    (botId) => {
      settled.push(botId)
    }
  )
  const succeed = (sessionId: string) =>
    emit({
      type: 'completion',
      completion: {
        scope: {
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          wslDistro: null,
          workspaceId: 'repo::/w',
          workspaceKind: 'git-worktree'
        },
        sessionId,
        turnId: 'turn',
        outcome: 'success',
        completedAt: 100
      }
    })
  return { succeed, settled, runs: () => state.runs }
}

it('a continued newest look supersedes the limited looks before it', () => {
  const looks = watch([
    { sessionId: 'look-1', startedAt: 1, endedAt: 2, error: 'limit', usageLimited: LIMITED },
    { sessionId: 'look-2', startedAt: 3, endedAt: 4, error: 'limit', usageLimited: LIMITED }
  ])
  looks.succeed('look-2')
  expect(looks.settled).toEqual(['bot'])
  expect(supersededLimitedLooks(looks.runs())).toEqual(['look-1'])
})

it('a continued older look settles nothing, so nothing is closed', () => {
  const looks = watch([
    { sessionId: 'look-1', startedAt: 1, endedAt: 2, error: 'limit', usageLimited: LIMITED },
    { sessionId: 'look-2', startedAt: 3, endedAt: 4, error: 'limit', usageLimited: LIMITED }
  ])
  looks.succeed('look-1')
  looks.succeed('other-chat')
  expect(looks.settled).toEqual([])
})

it('never settles an ephemeral usage-limited look, keeps open suggestions, and runs a fresh look after reset', async () => {
  const at = (hour: number, minute = 0): number => new Date(2026, 11, 2, hour, minute).getTime()
  const armedAt = new Date(2026, 10, 1).getTime()
  const priorSuggestion = {
    id: 'sug-1',
    title: 'Keep existing suggestion',
    why: 'Still relevant',
    ask: 'Check it',
    createdAt: at(7),
    runSessionId: 'look-prev',
    status: 'open' as const
  }
  const initialState = beginRun(
    {
      ...EMPTY_BOT_LOOK,
      armedAt,
      runs: [{ sessionId: 'look-prev', startedAt: at(6), endedAt: at(6, 5) }],
      suggestions: [priorSuggestion]
    },
    'look-ephemeral',
    at(8, 1)
  )
  const limitedState = endRun(
    initialState,
    'look-ephemeral',
    at(8, 2),
    'unfinished',
    false,
    false,
    {
      resetsAt: at(9)
    }
  )
  expect(limitedState.runs.at(-1)?.ephemeral).toBe(true)
  expect(limitedState.suggestions[0]?.status).toBe('open')

  // Round-trip through BotLookAroundStore so persistence keeps ephemeral: true.
  let saved = JSON.stringify({ bots: { bot: limitedState } })
  const store = new BotLookAroundStore(
    {
      read: () => saved,
      write: async (text) => {
        saved = text
      }
    },
    () => {}
  )
  expect(store.get('bot').runs.at(-1)?.ephemeral).toBe(true)

  // A follow-up turn succeeding in the ephemeral look's chat must not settle it or wipe open suggestions.
  let emit: (event: AgentSessionTurnCompletionEvent) => void = () => {}
  const settled: string[] = []
  watchContinuedLooks(
    {
      subscribeTurnCompletions: (subscriber) => {
        emit = subscriber.emit
        return () => {}
      }
    },
    store,
    () => at(9, 1),
    (botId) => settled.push(botId)
  )
  emit({
    type: 'completion',
    completion: {
      scope: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'repo::/w',
        workspaceKind: 'git-worktree'
      },
      sessionId: 'look-ephemeral',
      turnId: 'turn-followup',
      outcome: 'success',
      completedAt: at(9, 1)
    }
  })
  expect(settled).toEqual([])
  expect(store.get('bot').runs.at(-1)?.usageLimited).toEqual({ resetsAt: at(9) })
  expect(store.get('bot').suggestions[0]?.status).toBe('open')
  expect(
    suggest(
      store.get('bot'),
      'look-ephemeral',
      { title: 'Bogus', why: 'Empty thread', ask: 'None' },
      at(9, 1)
    ).outcome.ok
  ).toBe(false)

  // After the reset, the next scheduled tick starts a fresh look rather than waiting on the ephemeral chat.
  const bot: Bot = {
    id: 'bot',
    name: 'Helper',
    hostId: 'local',
    folder: 'bot',
    folderWorkspaceId: 'folder-1',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: armedAt,
    updatedAt: armedAt,
    lookAround: { ...LOOK_AROUND_DEFAULTS, on: true }
  }
  const started: string[] = []
  const now = at(9, 1)
  let continueChecks = 0
  const runner = new BotLookAroundRunner({
    bots: () => [bot],
    store,
    hadConversation: async () => true,
    sessions: {
      startConversation: async (_bot, input) => {
        started.push(input.sessionId!)
        return { sessionId: input.sessionId!, clientMessageId: 'm1', fingerprint: 'fp' }
      },
      sendToChat: async () => {
        throw new Error('unused')
      },
      release: async () => {}
    },
    watchTurns: async () => ({
      next: async () => ({ outcome: 'success' as const, message: '' }),
      dispose: () => {}
    }),
    stopTurn: async () => ({ outcome: 'accepted' as const }),
    turnRunning: () => false,
    usageLimitOf: async () => null,
    usageLimitContinues: async () => {
      continueChecks += 1
      return true
    },
    closeSupersededLooks: async () => {},
    turnOff: async () => {},
    power: {
      settled: () => true,
      checkFullWake: async () => true,
      suspends: () => 0,
      epoch: () => 0,
      awakeNow: () => now,
      wallNow: () => now,
      holdAwake: () => () => {}
    },
    now: () => now
  })
  await runner.tick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(continueChecks).toBe(0)
  expect(started).toHaveLength(1)
  expect(started[0]).not.toBe('look-ephemeral')
})
