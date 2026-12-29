import { abortSignalReason, throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { asPlainRecord } from '#shared/validation/plain-record'
import { codexRefusedThreadServer } from '../../../bots/tools/bot-tools-codex-conflicts'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  codexThreadIsActive,
  readCodexThreadId
} from '../../app-server/codex-structured-thread-facts'
import { codexForkModelOverrides } from '../../codex-fork-model-overrides'
import {
  extractCodexDatedPlainRolloutSuffix,
  readCodexGoneRunRolloutTailWithSize
} from './codex-gone-run-rollout'

const EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS = 5_000
const TERMINAL_TURN_STATUSES = new Set(['completed', 'failed', 'interrupted'])

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Fail-closed: only a complete rollout tail ending on `expectedTurnId` proves no external turn runs. */
export function isSettledCodexRolloutTail(tail: string, expectedTurnId: string): boolean {
  let state: 'running' | 'ended' | undefined
  let endedTurnId: string | undefined
  for (const line of tail.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asPlainRecord(JSON.parse(line))
    } catch {
      return false
    }
    if (!parsed) {
      return false
    }
    if (parsed.type !== 'event_msg') {
      continue
    }
    const payload = asPlainRecord(parsed.payload)
    const type = payload?.type
    if (type === 'task_started' || type === 'turn_started') {
      state = 'running'
      endedTurnId = undefined
    } else if (type === 'task_complete' || type === 'turn_complete' || type === 'turn_aborted') {
      state = 'ended'
      endedTurnId = nonEmptyString(payload?.turn_id) ?? undefined
    }
  }
  return state === 'ended' && endedTurnId === expectedTurnId
}

type ExternalSourceSnapshot = {
  sourceThread: Record<string, unknown>
  suffix: string
  latestTurnId: string
  size: number
}

async function readExternalSourceSnapshot(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  sourceThreadId: string
  home: string
  timeoutMs: number | null | undefined
  signal?: AbortSignal
}): Promise<ExternalSourceSnapshot | null> {
  const { connection, sourceThreadId, home, timeoutMs, signal } = input
  const read = asPlainRecord(
    await connection
      .request('thread/read', { threadId: sourceThreadId, includeTurns: false }, { timeoutMs })
      .catch(() => null)
  )
  const sourceThread = asPlainRecord(read?.thread)
  if (sourceThread?.id !== sourceThreadId || codexThreadIsActive(sourceThread)) {
    return null
  }
  const suffix = extractCodexDatedPlainRolloutSuffix(sourceThread.path, sourceThreadId)
  if (!suffix) {
    return null
  }
  throwIfSignalAborted(signal)
  const page = asPlainRecord(
    await connection
      .request(
        'thread/turns/list',
        { threadId: sourceThreadId, sortDirection: 'desc', limit: 1, itemsView: 'summary' },
        { timeoutMs }
      )
      .catch(() => null)
  )
  const latestTurn = Array.isArray(page?.data) ? asPlainRecord(page.data[0]) : null
  const latestTurnId = nonEmptyString(latestTurn?.id)
  const latestStatus = nonEmptyString(latestTurn?.status)
  if (!latestTurnId || !latestStatus || !TERMINAL_TURN_STATUSES.has(latestStatus)) {
    return null
  }
  const rollout = await readCodexGoneRunRolloutTailWithSize(home, suffix, signal).catch(() => null)
  if (!rollout || !isSettledCodexRolloutTail(rollout.tail, latestTurnId)) {
    return null
  }
  return { sourceThread, suffix, latestTurnId, size: rollout.size }
}

async function cleanupAbandonedFork(
  connection: Pick<CodexAppServerConnection, 'request'>,
  forkThreadId: string
): Promise<void> {
  await connection
    .request(
      'thread/unsubscribe',
      { threadId: forkThreadId },
      { timeoutMs: EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS }
    )
    .catch(() => undefined)
  await connection
    .request(
      'thread/delete',
      { threadId: forkThreadId },
      { timeoutMs: EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS }
    )
    .catch(() => undefined)
}

export async function tryForkIdleExternallyLockedCodexThread(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  sourceThreadId: string
  rolloutHome: string | null | undefined
  isHeldByOtherSession?: () => boolean
  threadSettings: Record<string, unknown>
  config: Record<string, unknown>
  threadConfig?: Record<string, unknown>
  model?: string
  timeoutMs: number | null | undefined
  signal?: AbortSignal
}): Promise<Record<string, unknown> | null> {
  const { connection, sourceThreadId, threadSettings, config, timeoutMs, signal } = input
  const home = nonEmptyString(input.rolloutHome)
  if (!home || input.isHeldByOtherSession?.()) {
    return null
  }
  throwIfSignalAborted(signal)
  const pre = await readExternalSourceSnapshot({
    connection,
    sourceThreadId,
    home,
    timeoutMs,
    signal
  })
  if (!pre || input.isHeldByOtherSession?.()) {
    return null
  }
  throwIfSignalAborted(signal)
  const sourceEffort = nonEmptyString(pre.sourceThread.reasoningEffort)
  const forkConfig =
    sourceEffort && !Object.hasOwn(config, 'model_reasoning_effort')
      ? { ...config, model_reasoning_effort: sourceEffort }
      : config
  let forked: unknown
  try {
    forked = await connection.request(
      'thread/fork',
      {
        threadId: sourceThreadId,
        ...threadSettings,
        ...(Object.keys(forkConfig).length > 0 ? { config: forkConfig } : {}),
        excludeTurns: true,
        threadSource: 'user',
        ...codexForkModelOverrides(input.model, pre.sourceThread)
      },
      { timeoutMs }
    )
  } catch (forkError) {
    if (input.threadConfig && codexRefusedThreadServer(forkError, input.threadConfig)) {
      throw forkError
    }
    return null
  }
  const forkThreadId = readCodexThreadId(forked)
  if (!forkThreadId || forkThreadId === sourceThreadId) {
    return null
  }
  // Recheck thread metadata, latest turn, rollout path, size and tail after fork so a concurrent
  // external turn, rewind, or Orca acquisition never drops work or creates a duplicate copy.
  const post =
    signal?.aborted || input.isHeldByOtherSession?.()
      ? null
      : await readExternalSourceSnapshot({
          connection,
          sourceThreadId,
          home,
          timeoutMs: timeoutMs ?? EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS
        }).catch(() => null)
  const settled =
    !signal?.aborted &&
    !input.isHeldByOtherSession?.() &&
    post !== null &&
    post.suffix === pre.suffix &&
    post.latestTurnId === pre.latestTurnId &&
    post.size === pre.size
  if (!settled) {
    await cleanupAbandonedFork(connection, forkThreadId)
    if (signal?.aborted) {
      throw abortSignalReason(signal)
    }
    return null
  }
  return asPlainRecord(forked)
}
