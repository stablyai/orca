import { setTimeout } from 'node:timers/promises'
import { abortSignalReason, throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { asPlainRecord } from '#shared/validation/plain-record'
import { codexRefusedThreadServer } from '../../../bots/tools/bot-tools-codex-conflicts'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  codexThreadIsActive,
  readCodexThreadId
} from '../../app-server/codex-structured-thread-facts'
import { readCodexTurns } from '../../codex-conversation-copy'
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

/** What the start that owns a copy must do with one it never gets to use. */
export type CodexForkCleanup = {
  /** Called as the fork is sent. `discard` waits a while for the reply, then deletes the copy, once. */
  onForkSent?: (discard: () => Promise<void>) => void
  /** The unused copy could not be deleted, so it stays in the user's Codex history. */
  onForkLeft?: (forkThreadId: string, error: unknown) => void
}

/** One copy's fate, decided once: the chat saves it as its own, or a closing start deletes it. */
export function unsavedCodexCopy(discard: () => Promise<void>) {
  let fate: 'open' | 'claimed' | 'deleting' = 'open'
  return {
    /** False when a close got here first: the copy is being deleted and must not be saved. */
    claim: (): boolean => {
      if (fate === 'open') {
        fate = 'claimed'
      }
      return fate === 'claimed'
    },
    /** For a claimed copy whose save surely failed. */
    discard,
    /** Every close waits for the same deletion; a claimed copy is left alone. */
    discardOnClose: async (): Promise<void> => {
      if (fate !== 'claimed') {
        fate = 'deleting'
        await discard()
      }
    }
  }
}

/** Null when Codex made no copy, or none that is surely separate from the source. */
function readForkThreadId(forked: unknown, sourceThreadId: string): string | null {
  const id = readCodexThreadId(forked)
  return id && id !== sourceThreadId ? id : null
}

async function deleteUnusedFork(
  connection: Pick<CodexAppServerConnection, 'request'>,
  threadId: string,
  onForkLeft: CodexForkCleanup['onForkLeft']
): Promise<void> {
  await connection
    .request('thread/delete', { threadId }, { timeoutMs: EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS })
    .catch((error: unknown) => onForkLeft?.(threadId, error))
}

/** The copy holds exactly the source's turns through the one it was pinned to. */
async function forkHoldsSourceTurns(
  connection: Pick<CodexAppServerConnection, 'request'>,
  sourceThreadId: string,
  forkThreadId: string,
  lastTurnId: string
): Promise<boolean> {
  const [source, copy] = await Promise.all(
    [sourceThreadId, forkThreadId].map((id) =>
      readCodexTurns(connection, id, Number.POSITIVE_INFINITY, 'notLoaded')
    )
  )
  return (
    source!.at(-1)?.id === lastTurnId &&
    source!.length === copy!.length &&
    source!.every((turn, index) => turn.id === copy![index]!.id)
  )
}

export async function tryForkIdleExternallyLockedCodexThread(
  input: {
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
  } & CodexForkCleanup
): Promise<Record<string, unknown> | null> {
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
  const sent = connection.request(
    'thread/fork',
    {
      threadId: sourceThreadId,
      ...threadSettings,
      ...(Object.keys(forkConfig).length > 0 ? { config: forkConfig } : {}),
      lastTurnId: pre.latestTurnId,
      excludeTurns: true,
      threadSource: 'user',
      ...codexForkModelOverrides(input.model, pre.sourceThread)
    },
    { timeoutMs }
  )
  const discardOnce = async (): Promise<void> => {
    // The reply and the deletion each get the full wait.
    const reply = await Promise.race([
      sent.catch(() => null),
      setTimeout(EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS, null, { ref: false })
    ])
    const id = readForkThreadId(reply, sourceThreadId)
    if (id) {
      await deleteUnusedFork(connection, id, input.onForkLeft)
    }
  }
  let discarding: Promise<void> | undefined
  const discard = (): Promise<void> => (discarding ??= discardOnce())
  input.onForkSent?.(discard)
  let forked: unknown
  try {
    forked = await sent
  } catch (forkError) {
    if (input.threadConfig && codexRefusedThreadServer(forkError, input.threadConfig)) {
      throw forkError
    }
    return null
  }
  const forkThreadId = readForkThreadId(forked, sourceThreadId)
  if (!forkThreadId) {
    return null
  }
  const unused = (): boolean =>
    discarding !== undefined || signal?.aborted === true || input.isHeldByOtherSession?.() === true
  // Recheck thread metadata, latest turn, rollout path, size and tail after fork so a concurrent
  // external turn, rewind, or Orca acquisition never drops work or creates a duplicate copy.
  const holds =
    !unused() &&
    (await forkHoldsSourceTurns(connection, sourceThreadId, forkThreadId, pre.latestTurnId).catch(
      () => false
    ))
  const post =
    holds && !unused()
      ? await readExternalSourceSnapshot({
          connection,
          sourceThreadId,
          home,
          timeoutMs: timeoutMs ?? EXTERNAL_LOCK_FORK_CLEANUP_TIMEOUT_MS
        }).catch(() => null)
      : null
  const settled =
    !unused() &&
    post !== null &&
    post.suffix === pre.suffix &&
    post.latestTurnId === pre.latestTurnId &&
    post.size === pre.size
  if (!settled) {
    await discard()
    if (signal?.aborted) {
      throw abortSignalReason(signal)
    }
    return null
  }
  return asPlainRecord(forked)
}
