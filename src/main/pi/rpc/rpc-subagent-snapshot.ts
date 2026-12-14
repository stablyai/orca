// pi-subagents' RPC run widget: one `PI_SUBAGENT_ASYNC_JSON:` line holding a bounded snapshot of
// its background runs. Read only the fields a progress row needs, each bounded and single-line.

import {
  isBoundedString,
  isRecord
} from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { AGENT_SUBAGENT_ID_MAX_LENGTH } from '../../../shared/agent-status/contracts/agent-status-subagent-snapshot'

const SNAPSHOT_PREFIX = 'PI_SUBAGENT_ASYNC_JSON:'
const SNAPSHOT_KIND = 'pi-subagents.async-status-snapshot'
/** pi-subagents caps its snapshot at 32 KiB; anything past twice that is not one. */
export const PI_SUBAGENT_SNAPSHOT_MAX_BYTES = 64 * 1024
export const MAX_SNAPSHOT_RUNS = 64
const MAX_LANES = 8
const MAX_TEXT_CHARS = 200

export type SnapshotState =
  | 'queued'
  | 'running'
  | 'complete'
  | 'failed'
  | 'partial'
  | 'paused'
  | 'stopped'
  | 'rejected'

export const SNAPSHOT_STATE_WORDS: Record<SnapshotState, string> = {
  queued: 'Queued',
  running: 'Working',
  complete: 'Completed',
  failed: 'Failed',
  partial: 'Partly completed',
  paused: 'Paused',
  stopped: 'Stopped',
  rejected: 'Rejected'
}
export const TERMINAL_SNAPSHOT_STATES: ReadonlySet<SnapshotState> = new Set([
  'complete',
  'failed',
  'partial',
  'stopped',
  'rejected'
])
export type SnapshotLane = {
  key: string
  label?: string
  state: SnapshotState
  tool?: string
  turns?: number
  tools?: number
  progress?: string
  model?: string
}

function isSnapshotState(value: unknown): value is SnapshotState {
  return typeof value === 'string' && Object.hasOwn(SNAPSHOT_STATE_WORDS, value)
}

/** Null for anything that is not a well-formed snapshot; an empty list when the widget is cleared. */
export function readSnapshotRuns(lines: unknown): { id: string; lanes: SnapshotLane[] }[] | null {
  if (lines === undefined || lines === null) {
    return []
  }
  const line = Array.isArray(lines)
    ? lines.find((entry) => typeof entry === 'string' && entry.startsWith(SNAPSHOT_PREFIX))
    : undefined
  // The cheap length check first; a UTF-16 unit can take up to 3 UTF-8 bytes, so count bytes too.
  if (
    typeof line !== 'string' ||
    line.length > PI_SUBAGENT_SNAPSHOT_MAX_BYTES ||
    Buffer.byteLength(line, 'utf8') > PI_SUBAGENT_SNAPSHOT_MAX_BYTES
  ) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice(SNAPSHOT_PREFIX.length))
  } catch {
    return null
  }
  if (
    !isRecord(parsed) ||
    parsed.kind !== SNAPSHOT_KIND ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.runs)
  ) {
    return null
  }
  const runs: { id: string; lanes: SnapshotLane[] }[] = []
  for (const node of parsed.runs.slice(0, MAX_SNAPSHOT_RUNS)) {
    if (!isRecord(node) || !isBoundedString(node.id, AGENT_SUBAGENT_ID_MAX_LENGTH)) {
      continue
    }
    const run = readLane(node, 'run')
    if (!run) {
      continue
    }
    const steps = (Array.isArray(node.children) ? node.children : [])
      .filter((child): child is Record<string, unknown> => isRecord(child) && child.kind === 'step')
      .slice(0, MAX_LANES)
      .flatMap((child, index) => readLane(child, `step-${index}`) ?? [])
    // A run lists its steps once it starts; until then the run is its one step.
    runs.push({ id: node.id, lanes: steps.length > 0 ? steps : [{ ...run, key: 'step-0' }] })
  }
  return runs
}

function readLane(node: Record<string, unknown>, key: string): SnapshotLane | null {
  const state = node.state
  if (!isSnapshotState(state)) {
    return null
  }
  const activity = isRecord(node.activity) ? node.activity : {}
  const label = optionalText(node.label)
  const tool = optionalText(activity.currentTool)
  const turns = count(activity.turnCount)
  const tools = count(activity.toolCount)
  const progress = optionalText(node.progressText)
  const model = optionalText(node.model)
  return {
    key,
    state,
    ...(label ? { label } : {}),
    ...(tool ? { tool } : {}),
    ...(turns ? { turns } : {}),
    ...(tools ? { tools } : {}),
    ...(progress ? { progress } : {}),
    ...(model ? { model } : {})
  }
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  // oxlint-disable-next-line no-control-regex -- the snapshot is child-authored display text
  const text = boundSnapshotText(value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' '))
  return text || undefined
}

export function boundSnapshotText(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  if (text.length <= MAX_TEXT_CHARS) {
    return text
  }
  const keep = MAX_TEXT_CHARS - 1
  const last = text.charCodeAt(keep - 1)
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? keep - 1 : keep)}…`
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
