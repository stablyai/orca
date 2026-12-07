import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../bots/bot.test-fixture'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'
import { withBotWorkerLaunchDefaults } from './worker-bot-launch-defaults'

const BOT_SESSION = testOrcaSessionId('9a2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8f')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION)
const BOT_HOME_FOLDER_ID = 'bot-home-1'
const BOT_HOME_WORKSPACE = `folder:${BOT_HOME_FOLDER_ID}`

function botCaller(): OrchestrationSessionCaller {
  return {
    address: BOT_ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_SESSION,
    sessionId: BOT_SESSION,
    workspaceId: BOT_HOME_WORKSPACE
  }
}

function createTerminalBotFixture(initialBot: Bot) {
  const base = createWorkerReleaseFixture()
  const { db, runtime } = base
  let activeBot = initialBot
  let seq = 0

  vi.spyOn(runtime.bots, 'list').mockImplementation(() => [activeBot])
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    seq += 1
    return {
      handle: `term_worker_${seq}`,
      worktreeId: 'repo::worktree',
      title: options?.title ?? 'worker'
    }
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    const id = /^term_worker_(\d+)$/.exec(handle)?.[1]
    return id ? `tab_worker_${id}:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb${id.padStart(2, '0')}` : null
  })
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match ? `pty-worker-${match[1]}:11111111-1111-4111-8111-111111111111` : null
  })
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
    const paneKey = runtime.getTerminalPaneKey(handle)
    const processIncarnation = runtime.getTerminalProcessIncarnation(handle)
    if (!paneKey || !processIncarnation || handle === 'term_coord') {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
    return {
      terminalHandle: handle,
      paneKey,
      processIncarnation,
      hostScope: { kind: 'local', hostId: 'local' }
    } as never
  })
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: false,
    reason: 'wsl'
  })

  async function callStart(params: Record<string, unknown>, ctx: RpcContext) {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerStart not found')
    }
    return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
  }

  async function failAndRelease(taskId: string, dispatchId: string): Promise<void> {
    expect(
      db.settleWorkerReport({
        taskId,
        dispatchId,
        outcome: 'failed',
        result: 'attempt failed'
      }).action
    ).toBe('settled')
    await expect(
      base.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'released' })
  }

  return {
    db,
    runtime,
    setBot: (next: Bot) => {
      activeBot = next
    },
    nextWorkerHandle: () => {
      seq += 1
      return `term_worker_${seq}`
    },
    callStart,
    failAndRelease
  }
}

describe('worker-start bot workerLaunch round-2 regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('drops unsupported OpenCode bot model defaults on new-top-level and new-child starts while keeping explicit --model strict', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'opencode',
      workerLaunch: { model: 'openai/gpt-5.2' }
    })
    const { db, runtime, nextWorkerHandle, callStart } = createTerminalBotFixture(bot)
    try {
      const caller = botCaller()
      const ctx: RpcContext = { runtime, orchestrationCaller: caller }

      expect(
        withBotWorkerLaunchDefaults(runtime, caller, {
          from: BOT_ADDRESS,
          spec: 'new top-level',
          worktree: 'new-top-level',
          agent: 'opencode'
        })
      ).toEqual({
        from: BOT_ADDRESS,
        spec: 'new top-level',
        worktree: 'new-top-level',
        agent: 'opencode'
      })
      expect(
        withBotWorkerLaunchDefaults(runtime, caller, {
          from: BOT_ADDRESS,
          spec: 'existing worktree',
          worktree: 'current',
          agent: 'opencode'
        })
      ).toMatchObject({
        agent: 'opencode',
        model: 'openai/gpt-5.2',
        botWorkerLaunchOptions: { model: 'openai/gpt-5.2' }
      })

      vi.spyOn(runtime, 'resolveOrchestrationAgentLauncher').mockImplementation((selector) =>
        selector === 'opencode' ? 'opencode' : undefined
      )
      vi.spyOn(runtime, 'waitForFreshWorkerComposer').mockImplementation(async (handle) => ({
        handle,
        condition: 'tui-idle',
        satisfied: true,
        status: 'running',
        exitCode: null
      }))
      vi.spyOn(runtime, 'probeOrchestrationOpenCodeModelLaunchSupport').mockResolvedValue(true)
      vi.spyOn(runtime, 'showRepo').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup resolution reads only repo hook metadata when present.
        { id: 'repo', path: '/tmp/repo' } as never
      )
      const createWorktree = vi
        .spyOn(runtime, 'createManagedWorktree')
        .mockImplementation(async (options) => {
          const handle = nextWorkerHandle()
          const terminal = { handle, worktreeId: `repo::${options.name}`, title: 'worker' }
          options.onStartupTerminalCreated?.(terminal)
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree creation reads only worktree identity and startupTerminal.
          return {
            worktree: {
              id: `repo::${options.name}`,
              repoId: 'repo',
              displayName: options.name
            },
            startupTerminal: terminal
          } as never
        })
      vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
        terminals: [],
        totalCount: 0,
        truncated: false
      })

      for (const [index, worktree] of (['new-top-level', 'new-child'] as const).entries()) {
        const started = await callStart(
          {
            spec: `flag-free opencode ${worktree}`,
            from: BOT_ADDRESS,
            worktree,
            repo: 'repo',
            name: `wt-${worktree}`,
            agent: 'opencode'
          },
          ctx
        )
        expect(started).toMatchObject({
          state: 'ready',
          launch: {
            requested: { agent: 'opencode', model: null, effort: null },
            effective: { agent: 'opencode', model: null, effort: null }
          }
        })
        expect(createWorktree.mock.calls[index]?.[0]).not.toHaveProperty('startupLaunchPreferences')

        await expect(
          callStart(
            {
              spec: `explicit opencode model ${worktree}`,
              from: BOT_ADDRESS,
              worktree,
              repo: 'repo',
              name: `wt-explicit-${worktree}`,
              agent: 'opencode',
              model: 'openai/gpt-5.2'
            },
            ctx
          )
        ).rejects.toMatchObject({
          code: 'capability_unsupported',
          message:
            'OpenCode model selection requires an existing worktree. Use --worktree current or an existing worktree selector, or omit --model.'
        })
      }
    } finally {
      db.close()
    }
  })

  it('preserves an effort-only bot choice on same-agent retries even after workerLaunch changes or clears, while validating inherited effort', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { options: { effort: 'high' } }
    })
    const { db, runtime, setBot, callStart, failAndRelease } = createTerminalBotFixture(bot)
    try {
      const ctx: RpcContext = { runtime, orchestrationCaller: botCaller() }

      const first = await callStart(
        {
          spec: 'effort-only terminal worker',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'claude'
        },
        ctx
      )
      if (!isStartReceipt(first) || !('taskId' in first) || typeof first.taskId !== 'string') {
        throw new Error('expected first start receipt')
      }
      expect(first).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'claude', model: null, effort: 'high' }
        }
      })
      expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { effort: 'high' }
      })
      await failAndRelease(first.taskId, first.dispatchId)

      setBot(
        makeTestBot({
          folderWorkspaceId: BOT_HOME_FOLDER_ID,
          agent: 'claude',
          workerLaunch: { options: { effort: 'low' } }
        })
      )
      const retriedAfterChange = await callStart(
        {
          task: first.taskId,
          from: BOT_ADDRESS,
          retryOf: first.dispatchId
        },
        ctx
      )
      if (!isStartReceipt(retriedAfterChange)) {
        throw new Error('expected retry receipt after bot effort change')
      }
      expect(retriedAfterChange).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: 'high' },
          effective: { agent: 'claude', model: null, effort: 'high' }
        }
      })
      expect(retriedAfterChange).not.toHaveProperty('warning')
      expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { effort: 'high' }
      })
      await failAndRelease(first.taskId, retriedAfterChange.dispatchId)

      setBot(
        makeTestBot({
          folderWorkspaceId: BOT_HOME_FOLDER_ID,
          agent: 'claude',
          workerLaunch: { options: { effort: 'high' } }
        })
      )
      const second = await callStart(
        {
          spec: 'effort-only terminal worker before clear',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'claude'
        },
        ctx
      )
      if (!isStartReceipt(second) || !('taskId' in second) || typeof second.taskId !== 'string') {
        throw new Error('expected second start receipt')
      }
      await failAndRelease(second.taskId, second.dispatchId)

      setBot(
        makeTestBot({
          folderWorkspaceId: BOT_HOME_FOLDER_ID,
          agent: 'claude'
        })
      )
      const retriedAfterClear = await callStart(
        {
          task: second.taskId,
          from: BOT_ADDRESS,
          retryOf: second.dispatchId
        },
        ctx
      )
      if (!isStartReceipt(retriedAfterClear)) {
        throw new Error('expected retry receipt after clearing workerLaunch')
      }
      expect(retriedAfterClear).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: 'high' },
          effective: { agent: 'claude', model: null, effort: 'high' }
        }
      })
      expect(retriedAfterClear).not.toHaveProperty('warning')
      expect(vi.mocked(runtime.createTerminal).mock.calls[3]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { effort: 'high' }
      })
      await failAndRelease(second.taskId, retriedAfterClear.dispatchId)

      await expect(
        callStart(
          {
            task: second.taskId,
            from: BOT_ADDRESS,
            retryOf: retriedAfterClear.dispatchId,
            effort: 'medium'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: '--effort requires --model.'
      })

      db.db.prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?').run(
        JSON.stringify({
          worktree: 'id:repo::worktree',
          resolvedWorktreeId: 'repo::worktree',
          agent: 'claude',
          launch: {
            requested: { agent: 'claude', model: null, effort: null },
            effective: { agent: 'claude', model: null, effort: 'ultracode' }
          }
        }),
        retriedAfterClear.dispatchId
      )

      const invalidInheritedEffort = await callStart(
        {
          task: second.taskId,
          from: BOT_ADDRESS,
          retryOf: retriedAfterClear.dispatchId
        },
        ctx
      )
      expect(invalidInheritedEffort).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'claude', model: null, effort: null }
        },
        warning:
          'not carrying over effort ultracode from the retried worker: Agent claude does not support effort ultracode.'
      })
      expect(vi.mocked(runtime.createTerminal).mock.calls[4]?.[1]).not.toHaveProperty(
        'launchPreferences'
      )
    } finally {
      db.close()
    }
  })
})
