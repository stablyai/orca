import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { BotWorkRecord, type BotWorkWorker } from './bot-work-record'
import { prepareBotWorkerStart } from './bot-work-start'
import { botWorkStoreFile } from './bot-work-ops'
import { workerBotWork } from './bot-work-worker.test-fixture'

const BOT = { id: 'bot-1', folderWorkspaceId: 'home-1' }
const HOME = { sessionId: 'home-chat', workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
// Each dispatch's stored host: 'local', or a paired server's environment id.
const HOSTS: Record<string, string> = {
  'd-local': 'local',
  'd-unread': 'env-1',
  'd-named': 'env-2',
  'd-blank': 'env-3',
  'd-spaces': 'env-4',
  'd-by-id': 'env-5',
  'd-local-spaces': 'local'
}
// Only these workers can be read now; the rest come back unread.
// 'd-by-id' is an unresolved server: its read falls back to the environment id.
const READABLE: Record<string, string> = {
  'd-named': 'build-box',
  'd-blank': '',
  'd-spaces': '   ',
  'd-by-id': 'env-5',
  'd-local-spaces': '   '
}

function worker(dispatchId: string, hostName: string): BotWorkWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    title: `work ${dispatchId}`,
    agent: 'claude',
    state: 'working',
    stopped: false,
    startFailed: false,
    host: HOSTS[dispatchId],
    hostName,
    worktreeId: null,
    startedAt: 1,
    settledAt: null
  }
}

describe('the work list names where each worker runs', () => {
  const dirs: string[] = []
  const opened: { dispose: () => void }[] = []
  afterEach(() => {
    for (const work of opened.splice(0)) {
      work.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("names a paired server only from its worker's read, never by its environment id", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-server-'))
    dirs.push(dir)
    const work = workerBotWork(botWorkStoreFile(dir))
    opened.push(work)
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) =>
        new Map(
          ids.filter((id) => id in READABLE).map((id) => [id, worker(id, READABLE[id])] as const)
        ),
      workspaces: () => async () => null,
      conversationTitle: () => 'Home',
      turnAddress: async () => null
    })
    for (const dispatchId of Object.keys(HOSTS)) {
      prepareBotWorkerStart(
        { bots: { list: () => [BOT] }, botWork: record, hostOf: (id) => HOSTS[id] },
        HOME
      )({ taskId: `task-${dispatchId}`, dispatchId })
      await vi.waitFor(async () =>
        expect((await work.store.liveRows()).some((row) => row.dispatchId === dispatchId)).toBe(
          true
        )
      )
    }

    const servers = Object.fromEntries(
      (await record.list('bot-1')).map((item) => [item.dispatchId, item.server])
    )
    expect(servers).toEqual({
      'd-local': null,
      'd-unread': 'a paired server (name unavailable)',
      'd-named': 'build-box',
      'd-blank': 'a paired server (name unavailable)',
      'd-spaces': 'a paired server (name unavailable)',
      'd-by-id': 'a paired server (name unavailable)',
      'd-local-spaces': null
    })
  })
})
