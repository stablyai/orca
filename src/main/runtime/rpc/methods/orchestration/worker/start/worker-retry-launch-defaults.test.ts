import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ClaudeManagedAccountSummary } from '#shared/agent-accounts/managed-account-types'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

type LaunchPreferences = {
  model: string | null
  effort: string | null
  account?: { id: string; email: string }
}
type RetryFlags = { agent?: string; model?: string; effort?: string }

const NOTHING_REQUESTED: LaunchPreferences = { model: null, effort: null }
const OPUS_MAX: LaunchPreferences = { model: 'opus', effort: 'max' }

function claudeAccount(id: string): ClaudeManagedAccountSummary {
  return {
    id,
    email: `${id}@example.com`,
    managedAuthRuntime: 'host',
    wslDistro: null,
    authMethod: 'subscription-oauth',
    organizationUuid: null,
    organizationName: null,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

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

const NO_LAUNCHER = {
  host: {
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        accounts: [claudeAccount('acct-b')],
        activeAccountId: null
      })
    }
  },
  orchestration: {
    resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
  },
  workers: { resolveOrchestrationAgentLauncher: () => undefined }
}

function retryDefaults(prior: { id: string; task_id: string }, flags: RetryFlags = {}) {
  return withRetryWorkerLaunchDefaults({ parts: NO_LAUNCHER }, db, prior.task_id, {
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

  describe('of an --account worker', () => {
    const pinned = { ...NOTHING_REQUESTED, account: { id: 'acct-b', email: 'b@example.com' } }
    const retry = (
      flags: RetryFlags & { account?: string; on?: string } = {},
      accounts = ['acct-b']
    ) => {
      const prior = startChatWorker(pinned, NOTHING_REQUESTED)
      const snapshot = { accounts: accounts.map(claudeAccount), activeAccountId: null }
      return withRetryWorkerLaunchDefaults(
        {
          parts: {
            ...NO_LAUNCHER,
            host: { accounts: { getClaudeAccountsSnapshot: () => snapshot } }
          }
        },
        db,
        prior.task_id,
        { retryOf: prior.id, worktree: 'current', ...flags }
      )
    }

    it('retries on the account it started on, unless the retry names one', async () => {
      expect(await retry({ agent: 'claude' })).toMatchObject({ agent: 'claude', account: 'acct-b' })
      expect((await retry({ account: 'acct-c' })).account).toBe('acct-c')
    })

    it('keeps the account off another agent and another host', async () => {
      expect((await retry({ agent: 'codex' })).account).toBeUndefined()
      expect((await retry({ on: 'server' })).account).toBeUndefined()
    })

    it('finds the account behind a follow-up that reused the live terminal', async () => {
      const origin = startChatWorker(pinned, NOTHING_REQUESTED)
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Continue the work' })
      const followUp = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        followUpOf: origin.id,
        startOptions: { launch: { requested: { agent: null }, effective: { agent: 'claude' } } }
      }).dispatch
      expect(await retryDefaults(followUp, { agent: 'claude' })).toMatchObject({
        account: 'acct-b'
      })
    })

    it('refuses a Claude alias, which cannot carry the account', async () => {
      const prior = startChatWorker(pinned, NOTHING_REQUESTED)
      await expect(
        withRetryWorkerLaunchDefaults(
          {
            parts: {
              ...NO_LAUNCHER,
              workers: { resolveOrchestrationAgentLauncher: () => 'claude' }
            }
          },
          db,
          prior.task_id,
          { retryOf: prior.id, worktree: 'current', agent: 'my-claude' }
        )
      ).rejects.toThrow('Retry with --agent claude')
    })

    it('refuses once that account is removed instead of retrying on another', async () => {
      await expect(retry({}, [])).rejects.toThrow('b@example.com, which was removed from Orca')
    })
  })
})
