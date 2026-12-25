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
    expect(note).toContain(
      'Unless `SOUL.md` has you do code work yourself, start a new worker in its workspace for code follow-ups'
    )
  })

  it('scopes follow-ups to code work and allows quick questions or small local edits directly', () => {
    const runningNote = botWorkTurnNote({
      row,
      worker: {
        ...finishedRemoteWorker('repo-1::/home/me/client-pack'),
        host: 'local',
        hostName: null,
        state: 'working',
        settledAt: null
      },
      workspace: { name: 'client-pack', branch: null, head: 'HEAD', pullRequest: null }
    })
    expect(runningNote).toContain("this conversation's worker is")
    expect(runningNote).toContain(
      'Unless `SOUL.md` has you do code work yourself, send code follow-ups on its work to it'
    )
    expect(runningNote).toContain(
      'handle quick questions or small, clear local file edits/renames yourself without messaging it (unless it is actively editing those exact files or you are asked to tell it)'
    )

    const unknownNote = botWorkTurnNote({ row, worker: null, workspace: null })
    expect(unknownNote).toContain(
      'Unless `SOUL.md` has you do code work yourself, send code follow-ups on its work to it'
    )
    expect(unknownNote).toContain(
      'handle quick questions or small, clear local file edits/renames yourself'
    )
  })
})
