import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotWorkerFallbackPolicySchema } from '#shared/bots/core/bot-worker-fallback'
import type { CommandHandler, HandlerContext } from '../../dispatch/dispatch'
import { BOT_SET_HANDLERS } from '../../bots/bot-set'
import { ORCHESTRATION_WORKER_RECOVERY_HANDLERS } from './worker-recovery-handlers'

const NOW = Date.parse('2026-12-27T12:00:00.000Z')

function makeBot(): Bot {
  return {
    id: 'bot_alpha',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'folder_home_1',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: NOW,
    updatedAt: NOW
  }
}

async function runCli(
  handler: CommandHandler,
  flags: Map<string, string | boolean>,
  call: (method: string, params?: Record<string, unknown>) => Promise<{ result: unknown }>
): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes handlers that only access flags, client.call, client.isRemote, and json.
  const ctx = {
    flags,
    client: { isRemote: false, call },
    json: true
  } as HandlerContext
  await handler(ctx)
}

describe('worker quota-pool CLI handlers', () => {
  it('configures fallback policy via bot set and clears it with off', async () => {
    let savedBot = makeBot()
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'bots.list') {
        return { result: { bots: [savedBot], threadReplies: false } }
      }
      if (method === 'bots.update') {
        const updates =
          typeof params.updates === 'object' && params.updates !== null ? params.updates : {}
        const rawFallback = 'workerFallback' in updates ? updates.workerFallback : undefined
        if (rawFallback === null) {
          savedBot = { ...savedBot, workerFallback: undefined }
        } else {
          const parsed = BotWorkerFallbackPolicySchema.safeParse(rawFallback)
          if (parsed.success) {
            savedBot = { ...savedBot, workerFallback: parsed.data }
          }
        }
        return { result: { bot: savedBot } }
      }
      throw new Error(`Unexpected RPC ${method}`)
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await runCli(
        BOT_SET_HANDLERS['bot set'],
        new Map<string, string | boolean>([
          ['bot', 'Alpha'],
          [
            'worker-fallback',
            JSON.stringify({
              enabled: true,
              candidates: [
                { agent: 'codex', model: 'm1', quotaPool: 'shared-pool' },
                { agent: 'grok', quotaPool: 'pool-b' }
              ]
            })
          ]
        ]),
        call
      )
      expect(savedBot.workerFallback?.enabled).toBe(true)
      expect(savedBot.workerFallback?.candidates).toHaveLength(2)

      await runCli(
        BOT_SET_HANDLERS['bot set'],
        new Map<string, string | boolean>([
          ['bot', 'Alpha'],
          ['worker-fallback', 'off']
        ]),
        call
      )
      expect(savedBot.workerFallback).toBeUndefined()
    } finally {
      logSpy.mockRestore()
    }
  })

  it('parses checkpoint record/read, quota-pools, and quota-pool-reset RPC arguments cleanly', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      if (method === 'orchestration.checkpointRecord') {
        return {
          result: {
            checkpoint: {
              ...params,
              worktreeId: params.worktreeId ?? null,
              dispatchId: null,
              revision: 1,
              updatedAt: new Date(NOW).toISOString()
            }
          }
        }
      }
      if (method === 'orchestration.checkpointRead') {
        return { result: { checkpoint: null, recovery: null } }
      }
      if (method === 'orchestration.quotaPoolsList') {
        return { result: { scopeId: 'bot_alpha', pools: [], latestRecovery: null } }
      }
      if (method === 'orchestration.quotaPoolReactivate') {
        return { result: { pool: { scopeId: 'bot_alpha', poolId: 'p1', state: 'available' } } }
      }
      throw new Error(`Unexpected RPC ${method}`)
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await runCli(
        ORCHESTRATION_WORKER_RECOVERY_HANDLERS['orchestration checkpoint-record'],
        new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['worktree', 'wt_1'],
          ['dirty', true],
          ['check', 'pnpm tc:node:passed:0 errors'],
          ['effect', 'git_push:uncertain:origin/feat:abc123']
        ]),
        call
      )
      expect(calls[0]?.method).toBe('orchestration.checkpointRecord')
      expect(calls[0]?.params.dirty).toBe(true)
      expect(calls[0]?.params.verification).toEqual([
        expect.objectContaining({ command: 'pnpm tc:node', status: 'passed', summary: '0 errors' })
      ])
      expect(calls[0]?.params.externalEffects).toEqual([
        expect.objectContaining({
          kind: 'git_push',
          status: 'uncertain',
          target: 'origin/feat',
          reference: 'abc123'
        })
      ])

      await runCli(
        ORCHESTRATION_WORKER_RECOVERY_HANDLERS['orchestration checkpoint-read'],
        new Map<string, string | boolean>([['worktree', 'wt_1']]),
        call
      )
      await runCli(
        ORCHESTRATION_WORKER_RECOVERY_HANDLERS['orchestration quota-pools'],
        new Map<string, string | boolean>([
          ['scope', 'bot_alpha'],
          ['task', 'task_1']
        ]),
        call
      )
      await runCli(
        ORCHESTRATION_WORKER_RECOVERY_HANDLERS['orchestration quota-pool-reset'],
        new Map<string, string | boolean>([
          ['scope', 'bot_alpha'],
          ['pool', 'p1']
        ]),
        call
      )
      expect(calls.map((c) => c.method)).toEqual([
        'orchestration.checkpointRecord',
        'orchestration.checkpointRead',
        'orchestration.quotaPoolsList',
        'orchestration.quotaPoolReactivate'
      ])
    } finally {
      logSpy.mockRestore()
    }
  })
})
