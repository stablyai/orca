import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotWorkRecord, type BotWorkWorker } from './bot-work-record'
import { botWorkStoreFile } from './bot-work-ops'
import { workerBotWork } from './bot-work-worker.test-fixture'

const THREAD = { source: 'slack', externalId: 'T1:C1:1.0' } as const

function worker(dispatchId: string): BotWorkWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    title: `work ${dispatchId}`,
    agent: 'claude',
    state: dispatchId === 'd-done' ? 'completed' : 'working',
    stopped: false,
    startFailed: false,
    host: 'local',
    hostName: null,
    worktreeId: `repo-1::/work/${dispatchId}`,
    startedAt: 1,
    settledAt: null
  }
}

describe('the work record through the bots DB worker', () => {
  const dirs: string[] = []
  const opened: { dispose: () => void }[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const store of opened.splice(0)) {
      store.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function storePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-parity-'))
    dirs.push(dir)
    return botWorkStoreFile(dir)
  }

  it('records every one of several starts for one conversation that land at once', async () => {
    const work = workerBotWork(storePath())
    opened.push(work)
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) => new Map(ids.map((id) => [id, worker(id)])),
      workspaces: () => async () => null,
      conversationTitle: () => null,
      turnAddress: async () => null
    })
    const ids = ['d-1', 'd-2', 'd-3', 'd-4']
    await Promise.all(
      ids.map((id) => record.started({ botId: 'bot-1', address: THREAD }, start(id)))
    )
    // A start the reads saw again records nothing more.
    await record.started({ botId: 'bot-1', address: THREAD }, start('d-2'))

    const rows = await work.store.liveRows('bot-1')
    expect(rows.map((row) => row.dispatchId).sort()).toEqual(ids)
    expect(rows.filter((row) => row.current)).toHaveLength(1)
  })
})

function start(dispatchId: string) {
  return { taskId: `task-${dispatchId}`, dispatchId, host: 'local' as const }
}
