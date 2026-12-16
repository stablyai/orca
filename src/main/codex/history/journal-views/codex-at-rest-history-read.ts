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
import { projectCodexHistoryItem } from './codex-history-projection'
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
  onParent?: () => void
  onDecline: () => void
}
export async function readCodexAtRestRolloutTurns(input: ReadInput) {
  const expectedId = input.threadId.toLowerCase()
  const turns = new Map<string, CodexAtRestRolloutTurn>()
  let segment: string | undefined, owner: string | undefined
  let selectedMetaSeen = false,
    activeTurnId: string | null = null
  const decline = (reason: string): never => {
    throw new DeclineError(reason)
  }
  const ensureTurn = (id: string) => {
    let t = turns.get(id)
    if (!t) {
      turns.set(id, (t = { id, status: 'inProgress', items: new Map(), runningItemIds: new Set() }))
    }
    return t
  }

  const put = (turn: CodexAtRestRolloutTurn, item: CodexThreadItem) => {
    if (isRunningItem(item.status)) {
      turn.runningItemIds.add(item.id)
    } else {
      turn.runningItemIds.delete(item.id)
    }
    turn.items.set(item.id, item)
  }
  const visitRecord = (d: local.CodexHistoryRecord): void => {
    if (!d.paginated) {
      decline('not-paginated')
    }
    const record = d.record ?? decline('malformed-record')
    const payload = readRecord(record.payload)
    const thread = readString(payload, 'thread_id')?.toLowerCase()
    if (segment !== d.segmentId) {
      segment = d.segmentId
      owner = readString(payload, 'id')?.toLowerCase()
      if (
        !owner ||
        (payload.thread_id != null && thread !== owner) ||
        (d.selected && (owner !== expectedId || payload.attached_thread === true))
      ) {
        decline('foreign-thread')
      }
      selectedMetaSeen = d.selected
      return
    }
    if (record.type === 'session_meta' || (payload.thread_id != null && thread !== owner)) {
      decline('foreign-thread')
    }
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
        const turnId = readString(payload, 'turn_id') ?? decline('unscoped-item')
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
        put(turn, item)
      }
      return
    }
    if (record.type === 'response_item' && payload.type === 'image_generation_call') {
      const id = readString(payload, 'id') ?? decline('unidentified-image')
      const pass = readRecord(payload.internal_chat_message_metadata_passthrough)
      const turnId = readString(pass, 'turn_id') ?? activeTurnId
      const turn = (turnId && turns.get(turnId)) || decline('unscoped-image')
      const existing = turn.items.get(id)
      if (!existing || isRunningItem(existing.status)) {
        const item = codexRolloutItem({ ...payload, type: 'ImageGeneration' })
        if (item) {
          put(turn, item)
        }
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
  return [...turns.values()]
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
  let start = -1
  if (view.latest !== null) {
    if (!view.terminal?.has(view.latest)) {
      return null
    }
    start = turns.findIndex((t) => t.id === view.latest)
  } else if (view.covered?.size) {
    const indices = new Map(turns.map((t, i) => [t.id, i]))
    for (const id of view.covered) {
      const i = indices.get(id)
      if (i === undefined) {
        return null
      }
      start = Math.max(start, i + 1)
    }
  } else if (view.importedAt !== null && turns.every((t) => t.startedAt !== undefined)) {
    if (turns.some((t) => t.startedAt! * 1000 <= view.importedAt!)) {
      turns = turns.filter((t) => t.startedAt! * 1000 > view.importedAt!)
      start = 0
    }
  }
  if (start < 0) {
    return null
  }
  const suffix = turns.slice(start)
  return suffix.every(
    (t) =>
      isComplete(t) &&
      (!view.known.has(t.id) || t.id === view.latest) &&
      [...t.items.values()].some(
        (i) =>
          i.type === 'userMessage' &&
          (i.role == null || i.role === 'user') &&
          projectCodexHistoryItem(i)
      )
  )
    ? suffix
    : null
}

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
