/**
 * Undo telemetry for a WSL move ("use this project here again"): one enum-only row per request
 * that got past the gate, with how it ended and a duration bucket. Nothing a user or host named leaves.
 */
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import { WSL_MOVE_UNDO_OUTCOME_VALUES } from '../../shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import type { WslMoveUseLocallyResult } from '../../shared/wsl-move/wsl-moved-project'
import type { WslMoveCutover } from '../../shared/wsl-move/wsl-move-cutover'
import { track } from './client'
import { durationBucket } from './wsl-move-telemetry'

type Props = EventProps<'wsl_move_undo'>

// Why: a new refusal reason must get its own telemetry value, not fall into `other` unnoticed.
type Reason = Exclude<Extract<WslMoveUseLocallyResult, { released: false }>['reason'], 'gated-off'>
type Snake<T extends string> = T extends `${infer Head}-${infer Tail}`
  ? `${Head}_${Snake<Tail>}`
  : T
type Unlisted = Exclude<Snake<Reason>, (typeof WSL_MOVE_UNDO_OUTCOME_VALUES)[number]>
const everyReasonListed: [Unlisted] extends [never] ? true : never = true
void everyReasonListed

export function wslMoveUndoOutcome(result: WslMoveUseLocallyResult): Props['outcome'] {
  if (result.released) {
    return 'released'
  }
  const value = result.reason.replaceAll('-', '_')
  return WSL_MOVE_UNDO_OUTCOME_VALUES.find((candidate) => candidate === value) ?? 'other'
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** Time since a move started, bucketed; a clock moved back reads as just now. */
export function wslMoveAgeBucket(ageMs: number): Exclude<Props['since_move_bucket'], 'none'> {
  if (!(ageMs >= HOUR_MS)) {
    return 'lt_1h'
  }
  if (ageMs < DAY_MS) {
    return '1h_24h'
  }
  if (ageMs < 7 * DAY_MS) {
    return '1d_7d'
  }
  return ageMs < 30 * DAY_MS ? '7d_30d' : 'gte_30d'
}

export type WslMoveUndoneMove = Pick<WslMoveCutover, 'startedAt' | 'initiator'>

/**
 * Runs one undo with its outcome reported; the undo's own result is returned as is. `run` notes
 * the move it found, so the row says who started that move and how long ago, never when.
 */
export async function runTrackedWslMoveUndo(
  now: () => number,
  run: (noteMove: (move: WslMoveUndoneMove) => void) => Promise<WslMoveUseLocallyResult>,
  {
    wallNow = Date.now,
    kind = 'use_here'
  }: { wallNow?: () => number; kind?: Props['undo_kind'] } = {}
): Promise<WslMoveUseLocallyResult> {
  const startedAt = now()
  let undone: WslMoveUndoneMove | null = null
  const moveProps = (): Pick<Props, 'initiator' | 'since_move_bucket' | 'undo_kind'> => ({
    undo_kind: kind,
    initiator: undone?.initiator ?? 'unknown',
    since_move_bucket: undone ? wslMoveAgeBucket(wallNow() - Date.parse(undone.startedAt)) : 'none'
  })
  let result: WslMoveUseLocallyResult
  try {
    result = await run((move) => {
      undone = move
    })
  } catch (error) {
    safeTrack({
      outcome: 'threw',
      duration_bucket: durationBucket(Math.max(0, now() - startedAt)),
      ...moveProps()
    })
    throw error
  }
  safeTrack({
    outcome: wslMoveUndoOutcome(result),
    duration_bucket: durationBucket(Math.max(0, now() - startedAt)),
    ...moveProps()
  })
  return result
}

function safeTrack(props: Props): void {
  try {
    // track() applies the consent gate and validates against the strict schema.
    track('wsl_move_undo', props)
  } catch {
    // Telemetry never costs an undo.
  }
}
