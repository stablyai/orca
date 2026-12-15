import { describe, expect, it } from 'vitest'
import { botWorkTurnNote } from './bot-work-turn-note'
import type { BotWorkRow } from './bot-work-store'
import type { BotWorkWorker } from './bot-work-types'

const row: BotWorkRow = {
  rowId: 'row-1',
  generation: 1,
  botId: 'bot-1',
  address: { source: 'chat', externalId: 'chat-1' },
  taskId: 'task-1',
  dispatchId: 'dispatch-1',
  host: 'env-1',
  current: true,
  askedInApp: false,
  createdAt: 1,
  closedAt: null,
  closeReason: null
}

function finishedRemoteWorker(worktreeId: string): BotWorkWorker {
  return {
    dispatchId: 'dispatch-1',
    taskId: 'task-1',
    title: 'Fix it',
    agent: 'claude',
    state: 'completed',
    stopped: false,
    startFailed: false,
    host: 'env-1',
    hostName: 'build-box',
    worktreeId,
    startedAt: 1,
    settledAt: 2
  }
}

describe('botWorkTurnNote', () => {
  it("quotes a finished remote worker's worktree id so a spaced or $ path survives a paste", () => {
    const note = botWorkTurnNote({
      row,
      worker: finishedRemoteWorker("repo-1::/home/me/My Work/$HOME's"),
      workspace: null
    })

    expect(note).toContain(`--worktree 'id:repo-1::/home/me/My Work/$HOME'\\''s' --spec '...'`)
  })
})
