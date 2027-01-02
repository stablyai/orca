import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeTakesFlagSettings } from './claude-structured-options'
import { asPlainRecord } from '#shared/validation/plain-record'

const CLAUDE_BG_COMPACTION_SETTINGS_WAIT_MS = 5_000

/** True when any non-flag Claude settings source explicitly sets `precomputeCompactionEnabled: false`;
 *  undefined when settings could not be read so unknown opt-outs are never overridden. */
function readClaudePrecomputeOptOut(settings: unknown): boolean | undefined {
  const sources = asPlainRecord(settings)?.sources
  if (!Array.isArray(sources)) {
    return undefined
  }
  for (const entry of sources) {
    const item = asPlainRecord(entry)
    if (!item || item.source === 'flagSettings') {
      continue
    }
    if (asPlainRecord(item.settings)?.precomputeCompactionEnabled === false) {
      return true
    }
  }
  return false
}

/** Serialized per-session sync of Claude's native `precomputeCompactionEnabled` flag while
 *  respecting explicit user/project/policy opt-outs and avoiding per-turn retry stalls on failure. */
export function syncClaudeBackgroundCompaction(input: {
  session: ClaudeSession
  wanted?: boolean
  backgroundCompaction?: () => boolean
  settings?: unknown
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
}): Promise<void> {
  const { session, settings, timeoutMs, logger } = input
  if (settings !== undefined) {
    const optedOut = readClaudePrecomputeOptOut(settings)
    if (optedOut !== undefined) {
      session.backgroundCompactionOptedOut = optedOut
    }
  }
  const previous = session.backgroundCompactionSync ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      if (session.readOnly || session.connection.closed) {
        return
      }
      const wanted = input.backgroundCompaction ? input.backgroundCompaction() : input.wanted
      if (wanted === undefined) {
        return
      }
      if (wanted && session.backgroundCompactionOptedOut !== false) {
        return
      }
      if (session.backgroundCompactionFailedFor !== wanted) {
        session.backgroundCompactionFailedFor = undefined
      }
      if (
        session.backgroundCompactionApplied === wanted ||
        session.backgroundCompactionFailedFor === wanted
      ) {
        return
      }
      try {
        if (!(await claudeTakesFlagSettings(session)) || session.connection.closed) {
          return
        }
        const currentWanted = input.backgroundCompaction ? input.backgroundCompaction() : wanted
        if (
          currentWanted !== wanted ||
          (currentWanted && session.backgroundCompactionOptedOut !== false) ||
          session.backgroundCompactionApplied === currentWanted
        ) {
          return
        }
        await session.connection.applyFlagSettings(
          { precomputeCompactionEnabled: currentWanted },
          ...(timeoutMs === undefined ? [] : [{ timeoutMs }])
        )
        session.backgroundCompactionApplied = currentWanted
        session.backgroundCompactionFailedFor = undefined
      } catch (error) {
        session.backgroundCompactionApplied = undefined
        session.backgroundCompactionFailedFor = wanted
        logger?.warn('applying Claude precomputeCompactionEnabled failed', {
          scope: 'claude-background-compaction',
          error
        })
      }
    })
  session.backgroundCompactionSync = next
  return next
}

export type ClaudeDispatchDeps = {
  /** An accepted model switch changed or outdated Claude's last report. */
  onModelSwitched?: () => void
  requestTimeoutMs?: number
  logger?: StructuredAgentSessionLogger
  backgroundCompaction?: () => boolean
}

export async function syncClaudeTurnBackgroundCompaction(input: {
  session: ClaudeSession
  backgroundCompaction?: () => boolean
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
  signal?: AbortSignal
}): Promise<void> {
  const { session, backgroundCompaction, timeoutMs, logger, signal } = input
  if (!backgroundCompaction || session.readOnly) {
    return
  }
  if (
    backgroundCompaction() &&
    session.backgroundCompactionOptedOut === undefined &&
    session.startupSettings
  ) {
    await waitForPromiseWithSignal(
      Promise.race([
        session.startupSettings,
        delay(CLAUDE_BG_COMPACTION_SETTINGS_WAIT_MS, undefined, { ref: false, signal })
      ]),
      signal
    )
  }
  const wanted = backgroundCompaction()
  if (!wanted || session.backgroundCompactionOptedOut === false) {
    await waitForPromiseWithSignal(
      syncClaudeBackgroundCompaction({ session, backgroundCompaction, timeoutMs, logger }),
      signal
    )
  }
}
