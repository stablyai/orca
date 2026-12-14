import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { watchContinuedLooks } from './bot-look-around-continued'
import { supersededLimitedLooks } from './bot-look-around-failures'
import { EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'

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
