// Reads and validates completed same-thread turns from a paginated Codex rollout on disk.

import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  isWslUncPath,
  normalizeWindowsTranscriptPath
} from '../../../../shared/file-access/wsl-paths'
import { isMissingTranscriptPathError } from '../../../ai-vault/discovery/session-path-absence'
import { codexHistoryRootStart } from '../../../native-chat/agent-session-journal/history-import/journal-codex-history-placement'
import * as local from '../../../native-chat/transcript-history/codex/codex-local-history'
import { CODEX_ROLLOUT_MAX_BYTES_ERROR } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { codexRolloutItem } from '../rollouts/codex-rollout-item-projection'
import type { CodexHistoryJournalView } from './codex-history-journal-view'

const DETERMINISTIC_ERRORS = new Set([
  CODEX_ROLLOUT_MAX_BYTES_ERROR,
  local.CODEX_LOCAL_HISTORY_MAX_RECORDS_ERROR,
  local.CODEX_LOCAL_HISTORY_MALFORMED_ERROR,
  local.CODEX_LOCAL_HISTORY_UNTERMINATED_ERROR
])
class DeclineError extends Error {}

export type CodexAtRestRolloutTurn = {
  id: string
  status: 'inProgress' | 'completed' | 'failed' | 'interrupted'
  startedAt?: number
  completedAt?: number
  durationMs?: number
  items: Map<string, CodexThreadItem>
  runningItemIds: Set<string>
}

const isComplete = (t: CodexAtRestRolloutTurn) =>
  t.status !== 'inProgress' && t.runningItemIds.size === 0
const isRunningItem = (s: unknown) => s === 'inProgress' || s === 'generating'
const finiteNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const isDeterministic = (err: unknown) =>
  err instanceof DeclineError ||
  (err instanceof Error &&
    (DETERMINISTIC_ERRORS.has(err.message) ||
      err.message.startsWith('Session transcript record exceeds ') ||
      (err.message.startsWith('The conversation ') &&
        err.message !== 'The conversation history source changed during import.')))

type ReadInput = {
  filePath: string
  sessionsDir: string
  threadId: string
  signal: AbortSignal
  assertCurrent?: () => void
  maxBytes: number
  maxRecords: number
  onDecline: () => void
}
export async function readCodexAtRestRolloutTurns(input: ReadInput) {
  const expectedId = input.threadId.toLowerCase()
  const turns = new Map<string, CodexAtRestRolloutTurn>()
  const order: string[] = []
  const seenSegments = new Set<string>()
  let selectedMetaSeen = false,
    activeTurnId: string | null = null
  const decline = (reason: string): never => {
    throw new DeclineError(reason)
  }
  const ensureTurn = (id: string) => {
    let t = turns.get(id)
    if (!t) {
      turns.set(id, (t = { id, status: 'inProgress', items: new Map(), runningItemIds: new Set() }))
      order.push(id)
    }
    return t
  }

  const visitRecord = (d: local.CodexHistoryRecord): void => {
    if (!d.paginated) {
      decline('not-paginated')
    }
    const record = d.record ?? decline('malformed-record')
    if (!seenSegments.has(d.segmentId)) {
      seenSegments.add(d.segmentId)
      if (!d.selected) {
        return
      }
      const meta =
        record.type === 'session_meta' ? readRecord(record.payload) : decline('missing-meta')
      const id =
        readString(meta, 'id') ?? readString(meta, 'session_id') ?? readString(meta, 'thread_id')
      if (!id || id.toLowerCase() !== expectedId || meta.attached_thread === true) {
        decline('foreign-thread')
      }
      selectedMetaSeen = true
      return
    }
    const payload = readRecord(record.payload)
    if (record.type === 'event_msg') {
      const type = readString(payload, 'type')
      const time = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN
      if (type === 'thread_rolled_back') {
        decline('thread-rolled-back')
      }
      if (type === 'task_started') {
        const turnId = readString(payload, 'turn_id') ?? decline('missing-turn-id')
        if (turns.has(turnId)) {
          decline('duplicate-turn')
        }
        ensureTurn(turnId).startedAt = codexHistoryRootStart(payload, time)
        activeTurnId = turnId
      } else if (type === 'task_complete' || type === 'turn_aborted') {
        const turnId = readString(payload, 'turn_id') ?? decline('missing-turn-id')
        const turn = ensureTurn(turnId)
        turn.status =
          type === 'turn_aborted' ? 'interrupted' : payload.error == null ? 'completed' : 'failed'
        turn.startedAt ??= codexHistoryRootStart(payload, time)
        turn.completedAt =
          finiteNum(payload.completed_at) ??
          (Number.isFinite(time) ? time / 1000 : turn.completedAt)
        turn.durationMs = finiteNum(payload.duration_ms) ?? turn.durationMs
        activeTurnId = activeTurnId === turnId ? null : activeTurnId
      } else if (type === 'item_started' || type === 'item_completed') {
        const pThread = readString(payload, 'thread_id')
        if (d.selected && pThread && pThread.toLowerCase() !== expectedId) {
          decline('foreign-item-thread')
        }
        const turnId = readString(payload, 'turn_id')
        if (!turnId) {
          return d.selected ? decline('unscoped-item') : undefined
        }
        const item = codexRolloutItem(payload.item)
        if (!item?.id) {
          return
        }
        const turn = ensureTurn(turnId)
        if (type === 'item_started') {
          if (!turn.items.has(item.id)) {
            turn.runningItemIds.add(item.id)
          }
          return
        }
        item.startedAtMs ??= finiteNum(payload.started_at_ms)
        item.completedAtMs ??= finiteNum(payload.completed_at_ms)
        if (isRunningItem(item.status)) {
          turn.runningItemIds.add(item.id)
        } else {
          turn.runningItemIds.delete(item.id)
        }
        turn.items.set(item.id, item)
      }
      return
    }
    if (record.type === 'response_item' && payload.type === 'image_generation_call') {
      const id = readString(payload, 'id')
      const pass = readRecord(payload.internal_chat_message_metadata_passthrough)
      const turnId = readString(pass, 'turn_id') ?? activeTurnId
      const turn = turnId ? turns.get(turnId) : undefined
      const existing = id && turn ? turn.items.get(id) : undefined
      const item =
        id && turn && (!existing || isRunningItem(existing.status))
          ? codexRolloutItem({ ...payload, type: 'ImageGeneration' })
          : null
      if (item && turn) {
        if (isRunningItem(item.status)) {
          turn.runningItemIds.add(item.id)
        } else {
          turn.runningItemIds.delete(item.id)
        }
        turn.items.set(item.id, item)
      }
    }
  }

  try {
    await local.readCodexLocalHistory({
      ...input,
      roots: [input.sessionsDir],
      strictLines: true,
      visitRecord,
      visit: () => {}
    })
  } catch (error) {
    input.signal.throwIfAborted()
    input.assertCurrent?.()
    if (isDeterministic(error)) {
      input.onDecline()
    }
    return null
  }
  if (!selectedMetaSeen) {
    input.onDecline()
    return null
  }
  return order.map((id) => turns.get(id)!)
}

const hasMissingAnswer = (t: CodexAtRestRolloutTurn, view: CodexHistoryJournalView) =>
  view.known.has(t.id) &&
  !view.assistants?.has(t.id) &&
  [...t.items.values()].some((item) => item.type === 'agentMessage')

export function selectCodexAtRestSuffixTurns(
  turns: readonly CodexAtRestRolloutTurn[],
  view: CodexHistoryJournalView
): readonly CodexAtRestRolloutTurn[] | null {
  const last = turns.at(-1)
  if ((last && !isComplete(last)) || turns.some((t) => hasMissingAnswer(t, view))) {
    return null
  }
  if (view.latest !== null) {
    const idx = view.terminal?.has(view.latest) ? turns.findIndex((t) => t.id === view.latest) : -1
    const suffix = idx >= 0 ? turns.slice(idx + 1) : null
    return suffix?.every((t) => !view.known.has(t.id) && isComplete(t)) ? suffix : null
  }
  if (view.covered?.size) {
    const byId = new Map(turns.map((t, i) => [t.id, i]))
    let maxIdx = -1
    for (const id of view.covered) {
      const i = byId.get(id)
      if (i === undefined) {
        return null
      }
      maxIdx = Math.max(maxIdx, i)
    }
    const suffix = turns.slice(maxIdx + 1)
    return suffix.every(isComplete) ? suffix : null
  }
  if (view.importedAt !== null && turns.every((t) => t.startedAt !== undefined)) {
    const overlap = turns.some((t) => t.startedAt! * 1000 <= view.importedAt!)
    const suffix = turns.filter((t) => t.startedAt! * 1000 > view.importedAt!)
    return overlap && suffix.every(isComplete) ? suffix : null
  }
  return null
}

export const toCodexAtRestTurnRecord = (threadId: string, t: CodexAtRestRolloutTurn) => ({
  id: t.id,
  threadId,
  status: t.status,
  ...(t.startedAt !== undefined && { startedAt: t.startedAt }),
  ...(t.completedAt !== undefined && { completedAt: t.completedAt }),
  ...(t.durationMs !== undefined && { durationMs: t.durationMs }),
  items: [...t.items.values()]
})

const isHostLocalPath = (p: string) =>
  isAbsolute(p) &&
  !(process.platform === 'win32' && p.startsWith('/') && !p.startsWith('//')) &&
  !isWslUncPath(normalizeWindowsTranscriptPath(p))

export async function admitCodexRolloutPath(
  root: string,
  candidate: string,
  ctx: { signal: AbortSignal; assertCurrent?: () => void }
) {
  if (!isHostLocalPath(root) || !isHostLocalPath(candidate)) {
    return { kind: 'rejected' as const }
  }
  ctx.signal.throwIfAborted()
  ctx.assertCurrent?.()
  let realRoot: string, path: string
  try {
    ;[realRoot, path] = await waitForPromiseWithSignal(
      Promise.all([realpath(resolve(root)), realpath(resolve(candidate))]),
      ctx.signal
    )
  } catch (error) {
    ctx.signal.throwIfAborted()
    ctx.assertCurrent?.()
    const kind = isMissingTranscriptPathError(error) ? ('missing' as const) : ('rejected' as const)
    return { kind }
  }
  ctx.assertCurrent?.()
  const rel = relative(realRoot, path)
  const ok = rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  return ok ? { kind: 'found' as const, path } : { kind: 'rejected' as const }
}
