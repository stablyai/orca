import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { WorkspaceCleanupRunFinishedEvent } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { CodexRolloutReferencesRequest } from '../../codex/history/cleanup/codex-rollout-history-references-protocol'
import { listAiVaultSessions } from '../../ai-vault/listing/cached-session-list'
import { listHostCodexRolloutHomes } from '../../codex/history/cleanup/codex-host-rollout-homes'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

vi.mock(import('../../ai-vault/listing/cached-session-list'), async (original) => ({
  ...(await original()),
  listAiVaultSessions: vi.fn()
}))
vi.mock(import('../../codex/history/cleanup/codex-host-rollout-homes'), async (original) => ({
  ...(await original()),
  listHostCodexRolloutHomes: vi.fn()
}))
vi.mock(import('../../worker-threads/worker-thread-spawn'), async (original) => ({
  ...(await original()),
  spawnWorkerThread: vi.fn()
}))

it('releases the hourly cleanup schedule when a Codex fork check never replies', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
  const root = mkdtempSync(join(tmpdir(), 'orca-cleanup-history-timeout-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const workspaces = join(root, 'workspaces')
  const repoPath = join(root, 'repos', 'app')
  const cwd = join(workspaces, 'app', 'gone')
  const codexHome = join(root, 'codex')
  const filePath = join(
    codexHome,
    'sessions',
    '2026',
    '01',
    '01',
    'rollout-2026-01-01T10-00-00-00000001-0000-4000-8000-000000000000.jsonl'
  )
  mkdirSync(repoPath, { recursive: true })
  mkdirSync(dirname(cwd), { recursive: true })
  mkdirSync(dirname(filePath), { recursive: true })
  mkdirSync(join(codexHome, 'thread-writer-locks'))
  const written = new Date('2026-01-01T10:00:00.000Z')
  writeFileSync(filePath, `${JSON.stringify({ type: 'session_meta', payload: { cwd } })}\n`)
  utimesSync(filePath, written, written)
  vi.setSystemTime(new Date('2026-02-01T10:00:00.000Z'))
  vi.mocked(listHostCodexRolloutHomes).mockResolvedValue({ homes: [codexHome], protectedRoots: [] })
  const session: AiVaultSession = {
    id: 'codex-rollout',
    executionHostId: 'local',
    agent: 'codex',
    sessionId: '00000001-0000-4000-8000-000000000000',
    title: 'Old rollout',
    filePath,
    cwd,
    branch: null,
    model: null,
    codexHome,
    createdAt: null,
    updatedAt: null,
    modifiedAt: written.toISOString(),
    messageCount: 0,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
  vi.mocked(listAiVaultSessions).mockResolvedValue({
    sessions: [session],
    issues: [],
    scannedAt: session.modifiedAt
  })

  const requested = Promise.withResolvers<number>()
  const retired = Promise.withResolvers<void>()
  const lostReplyWorker = Object.assign(new EventEmitter(), {
    postMessage(request: CodexRolloutReferencesRequest) {
      if (request.op === 'scan') {
        requested.resolve(request.id)
      }
    },
    async terminate() {
      retired.resolve()
      return 0
    }
  })
  const answered = new EventEmitter()
  const answeringWorker = Object.assign(answered, {
    postMessage(request: CodexRolloutReferencesRequest) {
      if (request.op !== 'abort') {
        // The next worker cannot verify the fork index, so the rollout remains protected.
        answered.emit('message', {
          id: request.id,
          ok: true,
          value: request.op === 'getIncompleteReasons' ? ['readError'] : false
        })
      }
    },
    terminate: async () => 0
  })
  vi.mocked(spawnWorkerThread).mockReturnValueOnce(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace only the worker transport used by the real client.
    lostReplyWorker as unknown as ReturnType<typeof spawnWorkerThread>
  )
  vi.mocked(spawnWorkerThread).mockReturnValueOnce(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same transport boundary, with a fresh worker response.
    answeringWorker as unknown as ReturnType<typeof spawnWorkerThread>
  )
  const first = Promise.withResolvers<WorkspaceCleanupRunFinishedEvent['run']>()
  const hourly = Promise.withResolvers<WorkspaceCleanupRunFinishedEvent['run']>()
  const runner = new WorkspaceCleanupRunner({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no worktree rule is enabled; the runtime only provides run events.
    runtime: {
      onClientEvent: () => () => {},
      notifyWorkspaceCleanupRunFinished: (run: WorkspaceCleanupRunFinishedEvent['run']) => {
        if (run.trigger === 'startup') {
          first.resolve(run)
        } else if (run.trigger === 'hourly') {
          hourly.resolve(run)
        }
      }
    } as unknown as OrcaRuntimeService,
    store: partialRuntimeStore({
      getRepos: () => [
        { id: 'app', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }
      ],
      getSettings: () => ({
        workspaceDir: workspaces,
        nestWorkspaces: true,
        deleteAgentTranscriptsWithWorkspace: true,
        workspaceCleanupPolicy: {
          botWorkspaces: { enabled: false },
          merged: { enabled: false },
          unchanged: { enabled: false, afterDays: 1 },
          inactive: { enabled: false, afterDays: 30, action: 'archive' },
          automationRuns: { enabled: false },
          orchestrationWorkers: { enabled: false },
          keepWhen: 'any-local-files'
        }
      })
    }),
    historyDirectory: root
  })
  runner.start()
  try {
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    const requestId = await requested.promise
    expect(runner.isRunning()).toBe(true)

    await vi.advanceTimersByTimeAsync(15 * 60_000)
    const startup = await first.promise
    expect(startup.error).toContain('Chat history sweep timed out after 15 minutes')
    expect(startup.finishedAt - startup.startedAt).toBe(15 * 60_000)
    expect(startup.chatHistory).toBeUndefined()
    expect(existsSync(filePath)).toBe(true)
    await retired.promise
    lostReplyWorker.emit('message', { id: requestId, ok: true, value: true })

    const report = await runner.report()
    expect(report.running).toBe(false)
    expect(report.runs[0].error).toBe(startup.error)
    // The run took 15 minutes, so the next one waits five times that.
    expect(report.nextRunAt).toBe(startup.finishedAt + 75 * 60_000)
    await vi.advanceTimersByTimeAsync(75 * 60_000)
    expect(await hourly.promise).toMatchObject({ chatHistory: { deleted: 0, failed: 0 } })
    expect(existsSync(filePath)).toBe(true)
  } finally {
    runner.stop()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
