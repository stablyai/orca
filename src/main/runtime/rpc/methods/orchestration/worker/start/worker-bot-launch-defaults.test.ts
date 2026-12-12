import { describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '../../../../../../../shared/bots/bot.test-fixture'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { startWorker } from '../worker-start-method'
import {
  AUTO_ADDRESS,
  AUTO_SESSION,
  BOT_ADDRESS,
  BOT_FOLDER_ID,
  BOT_SESSION,
  PARENT_INCARNATION,
  PARENT_PANE_KEY,
  WORKER_WORKSPACE,
  withBotHarness
} from './worker-bot-launch.test-fixture'

function workerSessionCaller(sessionId: string): OrchestrationSessionCaller {
  const branded = testOrcaSessionId(sessionId)
  return {
    address: formatOrcaSessionAddress(branded),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: branded,
    sessionId: branded,
    workspaceId: WORKER_WORKSPACE
  }
}

describe('bot worker-start launch inheritance', () => {
  it('inherits bot agent, model, and options across omitted --agent, --retry-of, and OpenCode new-child', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_FOLDER_ID,
      chatSessionId: BOT_SESSION,
      agent: 'claude',
      permissionMode: 'full-access',
      launch: { model: 'Qwen4-Max', options: { effort: 'high', fastMode: 'true' } }
    })
    await withBotHarness(
      {
        bot,
        settings: {
          nativeChatPermissionMode: 'ask',
          agentLaunchChoices: { claude: { model: 'claude-sonnet-4-6', options: { effort: 'low' } } }
        }
      },
      async (h) => {
        const first = (await startWorker(
          { from: BOT_ADDRESS, spec: 'Task 1', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )) as {
          state: string
          taskId: string
          dispatchId: string
          warning?: string
          launch: unknown
        }
        expect(first).toMatchObject({
          state: 'ready',
          launch: {
            requested: { agent: 'claude', model: 'Qwen4-Max', effort: 'high' },
            effective: { agent: 'claude', model: 'Qwen4-Max', effort: 'high' }
          }
        })
        expect(first.warning).toBeUndefined()
        expect(h.createdWorkers()[0]?.options).toEqual({
          model: 'Qwen4-Max',
          effort: 'high',
          fastMode: 'true',
          permissionMode: 'full-access'
        })

        h.db.settleWorkerReport({
          taskId: first.taskId,
          dispatchId: first.dispatchId,
          outcome: 'failed',
          result: 'retry me'
        })
        await startWorker(
          { from: BOT_ADDRESS, task: first.taskId, retryOf: first.dispatchId },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        expect(h.createdWorkers()[1]?.options).toEqual({
          model: 'Qwen4-Max',
          effort: 'high',
          fastMode: 'true',
          permissionMode: 'full-access'
        })
      }
    )

    await withBotHarness(
      {
        bot: makeTestBot({
          folderWorkspaceId: BOT_FOLDER_ID,
          agent: 'opencode',
          launch: { model: 'openai/gpt-5' }
        })
      },
      async (h) => {
        const oc = (await startWorker(
          { from: BOT_ADDRESS, spec: 'New child', worktree: 'new-child', repo: 'repo' },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )) as { state: string; warning?: string; launch: unknown }
        expect(oc.state).toBe('ready')
        expect(oc.warning).toBeUndefined()
        expect(oc.launch).toEqual({
          requested: { agent: 'opencode', model: 'openai/gpt-5', effort: null },
          effective: { agent: 'opencode', model: 'openai/gpt-5', effort: null }
        })
      }
    )
  })

  it('drops unsupported terminal bot models cleanly (dsh downgrade, OpenCode probe refusal) and seeds ACP-only retries without bogus warnings', async () => {
    await withBotHarness(
      {
        bot: makeTestBot({
          folderWorkspaceId: BOT_FOLDER_ID,
          agent: 'dsh',
          launch: { model: 'deepseek-official/deepseek-v4-flash', options: { effort: 'max' } }
        }),
        supportFor: (target) => typeof target !== 'string'
      },
      async (h) => {
        const downgraded = await startWorker(
          {
            from: BOT_ADDRESS,
            spec: 'Downgrade after create',
            worktree: 'new-child',
            repo: 'repo'
          },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        expect(downgraded).toMatchObject({
          state: 'ready',
          mode: { mode: 'terminal' },
          launch: {
            requested: { agent: 'dsh', model: null, effort: null },
            effective: { agent: 'dsh', model: null, effort: null }
          },
          warning: expect.stringContaining(
            'not carrying over model deepseek-official/deepseek-v4-flash / effort max from the bot:'
          )
        })
      }
    )

    await withBotHarness(
      {
        bot: makeTestBot({
          folderWorkspaceId: BOT_FOLDER_ID,
          agent: 'opencode',
          launch: { model: 'openai/gpt-5' }
        }),
        supportFor: () => false
      },
      async (h) => {
        vi.spyOn(h.runtime, 'probeOrchestrationOpenCodeModelLaunchSupport').mockRejectedValue(
          new OrchestrationError('capability_unsupported', 'OpenCode on WSL cannot pass --model.')
        )
        const ocTerminal = await startWorker(
          { from: BOT_ADDRESS, spec: 'OpenCode WSL terminal', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        expect(ocTerminal).toMatchObject({
          state: 'ready',
          mode: { mode: 'terminal' },
          launch: { effective: { agent: 'opencode', model: null, effort: null } },
          warning:
            'not carrying over model openai/gpt-5 from the bot: OpenCode on WSL cannot pass --model.'
        })
      }
    )

    await withBotHarness(
      {
        bot: makeTestBot({
          folderWorkspaceId: BOT_FOLDER_ID,
          agent: 'qoder-cn',
          launch: { model: 'Qwen4-Max', options: { effort: 'high' } }
        }),
        settings: { agentLaunchChoices: { 'qoder-cn': { model: 'Qwen3-Coder' } } }
      },
      async (h) => {
        const acp = (await startWorker(
          { from: BOT_ADDRESS, spec: 'ACP bot', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )) as { taskId: string; dispatchId: string }
        expect(acp).toMatchObject({
          state: 'ready',
          launch: { effective: { agent: 'qoder-cn', model: 'Qwen4-Max', effort: 'high' } }
        })
        h.db.settleWorkerReport({
          taskId: acp.taskId,
          dispatchId: acp.dispatchId,
          outcome: 'failed',
          result: 'retry acp bot'
        })
        const retriedBotAcp = (await startWorker(
          { from: BOT_ADDRESS, task: acp.taskId, retryOf: acp.dispatchId },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )) as { warning?: string }
        expect(retriedBotAcp.warning).toBeUndefined()
        expect(h.createdWorkers()[1]?.options).toMatchObject({ model: 'Qwen4-Max', effort: 'high' })

        const nonBot = (await startWorker(
          {
            from: 'term_coord',
            spec: 'Non-bot ACP worker',
            worktree: `id:${WORKER_WORKSPACE}`,
            agent: 'qoder-cn'
          },
          { runtime: h.runtime }
        )) as { taskId: string; dispatchId: string }
        h.db.settleWorkerReport({
          taskId: nonBot.taskId,
          dispatchId: nonBot.dispatchId,
          outcome: 'failed',
          result: 'retry non-bot acp'
        })
        const retriedNonBot = (await startWorker(
          { from: 'term_coord', task: nonBot.taskId, retryOf: nonBot.dispatchId },
          { runtime: h.runtime }
        )) as { state: string; warning?: string }
        expect(retriedNonBot.state).toBe('ready')
        expect(retriedNonBot.warning).toBeUndefined()
      }
    )
  })

  it('respects parent helper overrides, option-only bot helpers, /clear switches, automation setups, and unloaded host fallback', async () => {
    const bot = makeTestBot({
      id: 'bot-1',
      folderWorkspaceId: BOT_FOLDER_ID,
      chatSessionId: BOT_SESSION,
      agent: 'claude',
      launch: { model: 'Qwen4-Max', options: { effort: 'high' } }
    })
    await withBotHarness({ bot }, async (h) => {
      await startWorker(
        {
          from: BOT_ADDRESS,
          spec: 'Parent on Codex',
          worktree: `id:${WORKER_WORKSPACE}`,
          agent: 'codex',
          model: 'gpt-6.2-sol'
        },
        { runtime: h.runtime, orchestrationCaller: h.caller }
      )
      const parentCaller = workerSessionCaller(h.createdWorkers()[0]!.sessionId)
      const codexHelper = await startWorker(
        {
          from: parentCaller.address,
          spec: 'Helper inherits parent Codex',
          worktree: `id:${WORKER_WORKSPACE}`
        },
        { runtime: h.runtime, orchestrationCaller: parentCaller }
      )
      expect(codexHelper).toMatchObject({
        state: 'ready',
        launch: { effective: { agent: 'codex', model: 'gpt-6.2-sol', effort: null } }
      })
      const returnToBotAgent = await startWorker(
        {
          from: parentCaller.address,
          spec: 'Helper returns explicitly to bot Claude',
          worktree: `id:${WORKER_WORKSPACE}`,
          agent: 'claude'
        },
        { runtime: h.runtime, orchestrationCaller: parentCaller }
      )
      expect(returnToBotAgent).toMatchObject({
        state: 'ready',
        launch: { effective: { agent: 'claude', model: 'Qwen4-Max', effort: 'high' } }
      })
    })

    await withBotHarness(
      {
        bot: makeTestBot({
          folderWorkspaceId: BOT_FOLDER_ID,
          chatSessionId: BOT_SESSION,
          agent: 'claude',
          launch: { options: { effort: 'high', fastMode: 'true' } }
        }),
        settings: { agentLaunchChoices: { claude: { model: 'claude-sonnet-4-6' } } }
      },
      async (h) => {
        await startWorker(
          { from: BOT_ADDRESS, spec: 'Option-only parent', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        const parentCaller = workerSessionCaller(h.createdWorkers()[0]!.sessionId)
        const helper = (await startWorker(
          {
            from: parentCaller.address,
            spec: 'Option-only helper',
            worktree: `id:${WORKER_WORKSPACE}`
          },
          { runtime: h.runtime, orchestrationCaller: parentCaller }
        )) as { state: string; warning?: string }
        expect(helper.state).toBe('ready')
        expect(helper.warning).toBeUndefined()
        expect(h.createdWorkers()[1]?.options).toMatchObject({
          model: 'claude-sonnet-4-6',
          effort: 'high',
          fastMode: 'true'
        })
      }
    )

    await withBotHarness({ bot, clearedToProvider: 'codex' }, async (h) => {
      const cleared = await startWorker(
        { from: BOT_ADDRESS, spec: 'After /clear', worktree: `id:${WORKER_WORKSPACE}` },
        { runtime: h.runtime, orchestrationCaller: h.caller }
      )
      expect(cleared).toMatchObject({
        state: 'ready',
        launch: { effective: { agent: 'codex', model: null, effort: null } }
      })
    })

    const autoConfig = [
      {
        id: 'auto-1',
        bot: {
          botId: 'bot-1',
          runsIn: 'new',
          agentSetup: {
            agent: 'codex',
            launch: { model: 'gpt-6.2-sol', options: { effort: 'xhigh' } }
          }
        }
      }
    ]
    await withBotHarness(
      {
        bot,
        sessionId: AUTO_SESSION,
        sessionProvider: 'codex',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only automation bot setup fields.
        automations: autoConfig as never,
        runsByAutomation: new Map([['auto-1', [{ chatSessionId: AUTO_SESSION }]]])
      },
      async (h) => {
        const autoStarted = await startWorker(
          { from: AUTO_ADDRESS, spec: 'Automation run', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        expect(autoStarted).toMatchObject({
          state: 'ready',
          launch: { effective: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' } }
        })
      }
    )

    await withBotHarness(
      {
        bot,
        sessionId: AUTO_SESSION,
        sessionProvider: 'claude',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only automation bot setup fields.
        automations: autoConfig as never,
        runsByAutomation: new Map([['auto-1', [{ chatSessionId: AUTO_SESSION }]]])
      },
      async (h) => {
        const staleAuto = await startWorker(
          { from: AUTO_ADDRESS, spec: 'Prior-provider run', worktree: `id:${WORKER_WORKSPACE}` },
          { runtime: h.runtime, orchestrationCaller: h.caller }
        )
        expect(staleAuto).toMatchObject({
          state: 'ready',
          launch: { effective: { agent: 'claude', model: null, effort: null } }
        })
      }
    )

    await withBotHarness({ bot, withoutHost: true, supportFor: () => false }, async (h) => {
      const run = h.db.createRun({
        objective: 'Post-restart PTY worker',
        coordinatorHandle: BOT_ADDRESS,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: BOT_SESSION
      })
      const task = h.db.createTask({ runId: run.id, spec: 'Parent PTY task' })
      h.db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_parent',
        assigneePaneKey: PARENT_PANE_KEY,
        processIncarnation: PARENT_INCARNATION,
        creator: { kind: 'session', orcaSessionId: BOT_SESSION },
        maxDepth: 5
      })
      const unloaded = await startWorker(
        { from: 'term_parent', spec: 'Unloaded host helper', worktree: `id:${WORKER_WORKSPACE}` },
        { runtime: h.runtime }
      )
      expect(unloaded).toMatchObject({
        state: 'ready',
        mode: { mode: 'terminal' },
        launch: { effective: { agent: 'claude', model: 'Qwen4-Max', effort: 'high' } }
      })
    })
  })
})
