import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncCustomAcpAgents } from '../../../../../../acp/launch/custom-acp-launch-registry'
import { partialRuntimeStore } from '../../../../../construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { resolveLocalWorkerStartLaunch } from './launch/worker-opencode-model-preflight'
import type { WorkerStartInput } from './worker-start-input'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  syncCustomAcpAgents([])
  vi.restoreAllMocks()
  db.close()
})

type LaunchPreferences = { model: string | null; effort: string | null }
type RetryFlags = { agent?: string; model?: string; effort?: string }

const NOTHING_REQUESTED: LaunchPreferences = { model: null, effort: null }
const OPUS_MAX: LaunchPreferences = { model: 'opus', effort: 'max' }

function startChatWorker(
  requested: LaunchPreferences,
  effective: LaunchPreferences,
  followUpOf?: string
) {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Continue the work' })
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    followUpOf,
    startOptions: {
      agent: 'claude',
      launch: {
        requested: { agent: 'claude', ...requested },
        effective: { agent: 'claude', ...effective }
      }
    }
  }).dispatch
}

function startFollowUp(requested: LaunchPreferences, effective = OPUS_MAX) {
  return startChatWorker(requested, effective, startChatWorker(NOTHING_REQUESTED, effective).id)
}

function retryDefaults(prior: { id: string; task_id: string }, flags: RetryFlags = {}) {
  const parts = {
    orchestration: {
      resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
    },
    workers: { resolveOrchestrationAgentLauncher: () => undefined }
  }
  return withRetryWorkerLaunchDefaults({ parts }, db, prior.task_id, {
    retryOf: prior.id,
    worktree: 'current',
    ...flags
  })
}

describe('withRetryWorkerLaunchDefaults', () => {
  it('inherits the effective model and effort of a follow-up that requested neither', async () => {
    expect(await retryDefaults(startFollowUp(NOTHING_REQUESTED))).toMatchObject({
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })
  })

  it('never pins the defaults a first Dispatch started with', async () => {
    const params = await retryDefaults(startChatWorker(NOTHING_REQUESTED, OPUS_MAX))
    expect(params.agent).toBe('claude')
    expect(params.model).toBeUndefined()
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it('never adds an effective effort to a requested model', async () => {
    const params = await retryDefaults(startFollowUp({ model: 'sonnet', effort: null }))
    expect(params.model).toBe('sonnet')
    expect(params.effort).toBeUndefined()
  })

  it('never inherits an effective effort that has no model', async () => {
    const params = await retryDefaults(
      startFollowUp(NOTHING_REQUESTED, { model: null, effort: 'high' })
    )
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it.each([{ model: 'sonnet' }, { agent: 'codex' }])(
    'inherits nothing from the effective launch when the retry passes %o',
    async (flags) => {
      const params = await retryDefaults(startFollowUp(NOTHING_REQUESTED), flags)
      expect(params.model).toBe(flags.model)
      expect(params.effort).toBeUndefined()
      expect(params.inheritedLaunchPreferences).toBeUndefined()
    }
  )

  it('preserves a retried custom ACP agent even when a built-in executable alias shadows its id', async () => {
    const customId = 'shadowed-acp'
    syncCustomAcpAgents([
      {
        id: customId,
        name: 'Shadowed ACP',
        command: process.execPath,
        args: []
      }
    ])
    const firstTask = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Run custom ACP' })
    const first = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: firstTask.id,
      startOptions: {
        agent: customId,
        launch: {
          requested: { agent: customId, model: null, effort: null },
          effective: { agent: customId, model: 'acp-model', effort: null }
        }
      }
    }).dispatch
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Continue custom ACP' })
    const followUp = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      followUpOf: first.id,
      startOptions: {
        agent: customId,
        launch: {
          requested: { agent: customId, model: null, effort: null },
          effective: { agent: customId, model: 'acp-model', effort: null }
        }
      }
    }).dispatch

    const launchRuntime = new OrcaRuntimeService(partialRuntimeStore())
    vi.spyOn(launchRuntime.parts.workers, 'resolveOrchestrationAgentLauncher').mockImplementation(
      (selector) => (selector === customId ? 'claude' : undefined)
    )
    vi.spyOn(
      launchRuntime.parts.workers,
      'resolveOrchestrationAgentLauncherForTarget'
    ).mockImplementation(async (selector) => (selector === customId ? 'claude' : undefined))
    vi.spyOn(launchRuntime.parts.workers, 'validateOrchestrationAgentLauncher').mockReturnValue()
    const retryParts = {
      orchestration: {
        resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
      },
      workers: launchRuntime.parts.workers
    }

    const baseParams: WorkerStartInput = {
      from: 'term_coord',
      task: task.id,
      retryOf: followUp.id,
      worktree: 'current'
    }
    const inherited = await withRetryWorkerLaunchDefaults(
      { parts: retryParts },
      db,
      task.id,
      baseParams
    )
    const resolvedInherited = await resolveLocalWorkerStartLaunch({
      params: inherited,
      createsWorktree: false,
      existingWorktree: 'id:wt_1',
      reopensChat: false,
      targetLabel: { flag: '--worktree', value: 'current' },
      runtime: launchRuntime,
      resolveTarget: async () => ({ worktree: 'id:wt_1' })
    })
    expect(resolvedInherited.agent).toBeUndefined()
    expect(resolvedInherited.launch.customAcpAgent).toBe(customId)
    expect(resolvedInherited.warning).toContain('model acp-model')

    // Explicit --agent keeps executable-alias precedence and does not inherit custom ACP preferences.
    const explicitAlias = await withRetryWorkerLaunchDefaults({ parts: retryParts }, db, task.id, {
      ...baseParams,
      agent: customId
    })
    expect(explicitAlias.model).toBeUndefined()
    expect(explicitAlias.inheritedLaunchPreferences).toBeUndefined()
    const resolvedExplicit = await resolveLocalWorkerStartLaunch({
      params: explicitAlias,
      createsWorktree: false,
      existingWorktree: 'id:wt_1',
      reopensChat: false,
      targetLabel: { flag: '--worktree', value: 'current' },
      runtime: launchRuntime,
      resolveTarget: async () => ({ worktree: 'id:wt_1' })
    })
    expect(resolvedExplicit.agent).toBe('claude')
    expect(resolvedExplicit.launch.customAcpAgent).toBeUndefined()

    // Explicit built-in --agent also does not inherit custom ACP preferences via the shadowing alias.
    const explicitBuiltin = await withRetryWorkerLaunchDefaults(
      { parts: retryParts },
      db,
      task.id,
      {
        ...baseParams,
        agent: 'claude'
      }
    )
    expect(explicitBuiltin.model).toBeUndefined()
    expect(explicitBuiltin.inheritedLaunchPreferences).toBeUndefined()

    // Retrying an open-chat follow-up (where only launch.effective.agent was recorded) keeps the custom ACP agent.
    const openChatTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'Open chat follow-up'
    })
    const openChatFollowUp = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: openChatTask.id,
      followUpOf: followUp.id,
      startOptions: {
        agent: null,
        launch: {
          requested: { agent: null, model: null, effort: null },
          effective: { agent: customId, model: 'acp-model', effort: null },
          effectiveSource: 'session'
        }
      }
    }).dispatch
    const inheritedOpenChat = await withRetryWorkerLaunchDefaults(
      { parts: retryParts },
      db,
      openChatTask.id,
      { ...baseParams, task: openChatTask.id, retryOf: openChatFollowUp.id }
    )
    const resolvedOpenChat = await resolveLocalWorkerStartLaunch({
      params: inheritedOpenChat,
      createsWorktree: false,
      existingWorktree: 'id:wt_1',
      reopensChat: false,
      targetLabel: { flag: '--worktree', value: 'current' },
      runtime: launchRuntime,
      resolveTarget: async () => ({ worktree: 'id:wt_1' })
    })
    expect(resolvedOpenChat.agent).toBeUndefined()
    expect(resolvedOpenChat.launch.customAcpAgent).toBe(customId)

    // Retrying onto a paired remote server does not mark a local custom ACP agent or inherit its preferences.
    const remoteRetry = await withRetryWorkerLaunchDefaults({ parts: retryParts }, db, task.id, {
      ...baseParams,
      on: 'remote-server'
    })
    expect(remoteRetry.inheritedCustomAcpAgent).toBeUndefined()
    expect(remoteRetry.model).toBeUndefined()
    expect(remoteRetry.inheritedLaunchPreferences).toBeUndefined()

    // If the custom ACP agent was removed, retrying without --agent refuses instead of switching to the alias.
    syncCustomAcpAgents([])
    await expect(
      resolveLocalWorkerStartLaunch({
        params: inherited,
        createsWorktree: false,
        existingWorktree: 'id:wt_1',
        reopensChat: false,
        targetLabel: { flag: '--worktree', value: 'current' },
        runtime: launchRuntime,
        resolveTarget: async () => ({ worktree: 'id:wt_1' })
      })
    ).rejects.toMatchObject({ code: 'agent_unconfigured' })
  })

  it('restores forkCurrent intent without trusting recorded forkSourceSessionId on explicit retry', async () => {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Forked sub-task' })
    const prior = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {
        agent: 'codex',
        resolvedWorktreeId: 'wt_fork_1',
        forkCurrent: true,
        forkSourceSessionId: 'recorded-source-session-id'
      }
    }).dispatch
    const parts = {
      orchestration: {
        resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
      },
      workers: { resolveOrchestrationAgentLauncher: () => undefined }
    }
    const retryInput: {
      retryOf: string
      worktree?: string
      agent?: string
      forkCurrent?: boolean
    } = { retryOf: prior.id }
    const restored = await withRetryWorkerLaunchDefaults({ parts }, db, task.id, retryInput)
    expect(restored.forkCurrent).toBe(true)
    expect(restored.agent).toBe('codex')
    expect(restored.worktree).toBe('id:wt_fork_1')
    expect(restored.inheritedWorktree).toBe(true)
    expect('forkSourceSessionId' in restored).toBe(false)
  })
})
