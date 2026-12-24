import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { lock } from '../../shared/filesystem/file-lock'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { RuntimeClientError } from '../runtime/connection/types'
import { withNativeCodexRecoveryServer, type NativeRequest } from './native-codex-proxy'

const goalResponse = z.object({
  goal: z
    .object({
      threadId: z.string(),
      createdAt: z.number(),
      objective: z.string(),
      status: z.string()
    })
    .nullable()
})
const threadResponse = z.object({
  thread: z.object({ id: z.string(), status: z.object({ type: z.string() }) })
})
const quotaWindow = z.object({ usedPercent: z.number().nonnegative() }).nullish()
const quotaResponse = z.object({
  rateLimits: z.object({ primary: quotaWindow, secondary: quotaWindow })
})

export async function recoverNativeGoal(threadId: string, request: NativeRequest) {
  async function readGoal() {
    const { goal } = goalResponse.parse(await request('thread/goal/get', { threadId }))
    if (goal && goal.threadId !== threadId) {
      throw new Error('Codex returned a different thread')
    }
    return goal
  }
  async function readStatus() {
    const { thread } = threadResponse.parse(
      await request('thread/read', { threadId, includeTurns: false })
    )
    if (thread.id !== threadId) {
      throw new Error('Codex returned a different thread')
    }
    return thread.status.type
  }
  const original = await readGoal()
  if (original?.status !== 'usageLimited') {
    return { outcome: 'skipped', goalStatus: original?.status ?? 'missing' }
  }
  const { rateLimits } = quotaResponse.parse(await request('account/rateLimits/read', {}))
  const { primary, secondary } = rateLimits
  if (!primary && !secondary) {
    return { outcome: 'quota_unknown' }
  }
  if ([primary, secondary].some((window) => window && window.usedPercent >= 100)) {
    return { outcome: 'rate_limited' }
  }

  if ((await readStatus()) === 'notLoaded') {
    // Load the persisted native thread without overriding its workspace or starting a turn.
    let response: unknown
    try {
      response = await request('thread/resume', { threadId, excludeTurns: true })
    } catch (error) {
      if (
        error instanceof Error &&
        error.message
          .toLowerCase()
          .includes(`thread ${threadId.toLowerCase()} already has an active writer`)
      ) {
        return { outcome: 'thread_in_use', goalStatus: original.status }
      }
      throw error
    }
    const { thread } = threadResponse.parse(response)
    if (thread.id !== threadId) {
      throw new Error('Codex resumed a different thread')
    }
  }
  const status = await readStatus()
  if (status !== 'idle') {
    return { outcome: 'skipped', threadStatus: status }
  }
  function sameGoal(goal: z.infer<typeof goalResponse>['goal']): boolean {
    return goal?.createdAt === original?.createdAt && goal?.objective === original?.objective
  }
  const current = await readGoal()
  if (!sameGoal(current) || current?.status !== 'usageLimited') {
    return { outcome: 'goal_changed', goalStatus: current?.status ?? 'missing' }
  }
  await request('thread/goal/set', { threadId, origin: 'user', status: 'active' })
  const deadline = Date.now() + 10000
  do {
    const threadStatus = await readStatus()
    const goal = await readGoal()
    if (!sameGoal(goal) || goal?.status !== 'active') {
      return { outcome: 'goal_changed', goalStatus: goal?.status ?? 'missing' }
    }
    if (threadStatus === 'active') {
      return { outcome: 'resumed', goalStatus: goal.status, threadStatus }
    }
    await delay(500)
  } while (Date.now() < deadline)
  return { outcome: 'unconfirmed' }
}

export const resumeNativeCodexGoal: CommandHandler = async ({ flags, json }) => {
  if (['id', 'text', 'now', 'retry-request'].some((flag) => flags.has(flag))) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --resume-codex-goal <thread-id> without a chat ID, message, --now or --retry-request.'
    )
  }
  const environment = flags.get('environment') ?? process.env.ORCA_ENVIRONMENT?.trim()
  if (
    process.env.ORCA_CLI_CWD ||
    flags.has('pairing-code') ||
    (environment && !isLocalEnvironmentSelector(environment)) ||
    (process.env.ORCA_PAIRING_CODE?.trim() && !isLocalEnvironmentSelector(flags.get('environment')))
  ) {
    throw new RuntimeClientError(
      'worktree_execution_host_unresolved',
      'Run directly on the Codex host outside forwarded shells. Use --environment local to override an inherited remote selection.'
    )
  }
  const threadId = getRequiredStringFlag(flags, 'resume-codex-goal').toLowerCase()
  if (!z.uuid().safeParse(threadId).success) {
    throw new RuntimeClientError('invalid_argument', 'Use a native Codex thread UUID.')
  }
  const release = await lock(join(tmpdir(), `orca-native-goal-${threadId}`))
  try {
    const result = await withNativeCodexRecoveryServer((request) =>
      recoverNativeGoal(threadId, request)
    )
    if (json) {
      console.log(JSON.stringify({ threadId, ...result }))
    } else {
      console.log(
        `${threadId}: ${result.outcome} ${result.goalStatus ?? result.threadStatus ?? ''}`.trim()
      )
    }
    if (result.outcome === 'unconfirmed' || result.outcome === 'quota_unknown') {
      process.exitCode = 2
    }
  } finally {
    await release()
  }
}
