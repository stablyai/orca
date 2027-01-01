import { hasControllingTty } from '#shared/terminal/pty/native-process/posix-controlling-terminal'
import { recognizeForegroundCandidates } from '#shared/agent-status/process/foreground-process-selection'
import { getFirstCommandToken } from '#shared/shell/command-resolution/command-token-scanner'
import type {
  PosixFence,
  RemoteForegroundEvidence,
  WindowsFence
} from '#shared/terminal/pty/foreground/foreground-process-evidence'
import {
  getProcessTableIndex,
  type ProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import type {
  BatchedForegroundProcessRequest,
  BatchedForegroundProcessResult,
  RemoteForegroundEvidenceOptions
} from './agent-process-batch'

type ResolveForegroundProcesses = (
  index: ProcessTableIndex,
  requests: readonly BatchedForegroundProcessRequest[]
) => BatchedForegroundProcessResult[]

/** Resolve a host-stamped, fenced observation from one complete process-table capture. */
export function resolveRemoteForegroundEvidenceFromRows(
  request: BatchedForegroundProcessRequest,
  options: RemoteForegroundEvidenceOptions,
  rows: readonly ProcessTableRow[],
  resolveForegroundProcesses: ResolveForegroundProcesses
): RemoteForegroundEvidence {
  const metadata = {
    authorityGeneration: options.authorityGeneration,
    observationEpoch: options.observationEpoch,
    capturedAgeMs: options.capturedAgeMs,
    ptyId: options.ptyId,
    ptyIncarnationId: options.ptyIncarnationId
  }
  if (!options.ptyIncarnationId || !options.ptyId || rows.length === 0) {
    return { ...metadata, verdict: 'unverifiable', reason: 'process_table_unreadable' }
  }
  if (options.platform === 'win32') {
    // Windows SSH lacks native process-table, creation-time and ConPTY session proof; descendant names cannot authorize foreground identity.
    const fence: WindowsFence = {
      platform: 'windows',
      rootProcessId: request.rootPid,
      rootCreationTime: 'unavailable',
      sessionId: 'unavailable'
    }
    void fence
    return { ...metadata, verdict: 'unverifiable', reason: 'windows_ssh_foreground_unavailable' }
  }
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(request.rootPid)
  if (!root || root.pgid === undefined || root.tpgid === undefined) {
    return { ...metadata, verdict: 'unverifiable', reason: 'anchor_missing' }
  }
  if (!hasControllingTty(root.tty) || root.tpgid <= 0 || !root.startTime) {
    return { ...metadata, verdict: 'unverifiable', reason: 'fence_incomplete' }
  }
  const resolved = resolveForegroundProcesses(index, [request])[0]
  if (!resolved?.available) {
    return {
      ...metadata,
      verdict: 'unverifiable',
      reason: resolved?.reason ?? 'capture_incomplete'
    }
  }
  const descendants = collectDescendantRows(index, root.pid)
  // Another controlling terminal falls outside this pane; its work cannot prove this shell idle.
  if (descendants.some((row) => hasControllingTty(row.tty) && row.tty !== root.tty)) {
    return { ...metadata, verdict: 'unverifiable', reason: 'tty_boundary' }
  }
  // Without a multiplexer/session fence, apparent foreground ancestry cannot establish user focus.
  // Match the executable only: prompt text or file arguments named `screen`/`tmux` are not one.
  if (
    [root, ...descendants].some((row) =>
      MULTIPLEXER_EXECUTABLE_RE.test(normalizeBasename(getFirstCommandToken(row.command)))
    )
  ) {
    return { ...metadata, verdict: 'unverifiable', reason: 'multiplexer_boundary' }
  }
  if (descendants.some((row) => row.pgid === root.tpgid && !hasControllingTty(row.tty))) {
    return { ...metadata, verdict: 'unverifiable', reason: 'fence_incomplete' }
  }
  const foreground = descendants.filter((row) => row.pgid === root.tpgid && row.tty === root.tty)
  const recognized = recognizeForegroundCandidates(foreground, [root, ...descendants])
  // One agent can hold two rows (npm Codex: node codex.js spawning native codex; Gemini relaunching itself in node):
  // that names it, and the outermost row is its fence. Two different agents prove neither.
  if (new Set(recognized.map((entry) => entry.recognized.agent)).size > 1) {
    return { ...metadata, verdict: 'unverifiable', reason: 'ambiguous_foreground_group' }
  }
  const outermost = recognized[0]
  const fence: PosixFence = {
    platform: 'posix',
    shellPid: root.pid,
    shellStartTime: root.startTime,
    tty: root.tty,
    foregroundPgid: root.tpgid,
    ...(outermost?.candidate.startTime
      ? { process: { pid: outermost.candidate.pid, startTime: outermost.candidate.startTime } }
      : {})
  }
  if (outermost && !outermost.candidate.startTime) {
    return { ...metadata, verdict: 'unverifiable', reason: 'candidate_start_time_missing' }
  }
  if (options.onCommandLines) {
    options.onCommandLines(
      selectLiveForegroundCommandLines(
        foreground,
        recognized.map((entry) => entry.candidate),
        request.fallbackProcess
      )
    )
  }
  return {
    ...metadata,
    verdict: 'live',
    processName: outermost?.recognized.processName ?? null,
    fence
  }
}

/** Pure POSIX foreground-group argv selector shared by daemon host inspection and local provider inspection. */
export function selectForegroundGroupCommandLines(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  fallbackProcess: string | null | undefined
): readonly string[] | undefined {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root || root.tpgid === undefined || root.tpgid <= 0) {
    return undefined
  }
  const foreground = rows.filter(
    (row) => row.pgid === root.tpgid && (!hasControllingTty(root.tty) || row.tty === root.tty)
  )
  return selectLiveForegroundCommandLines(foreground, [], fallbackProcess)
}

const MAX_FOREGROUND_COMMAND_LINES = 8
const MAX_FOREGROUND_COMMAND_LINE_CHARS = 1024
const NON_LIVE_STAT_RE = /^[ZTt]/
// `tmux: server` is the tmux daemon's rewritten argv[0]; GNU screen uppercases its session leader.
const MULTIPLEXER_EXECUTABLE_RE = /^(?:tmux:?|screen)$/

export function unverifiableRemoteForegroundEvidence(
  meta: {
    sessionId: string
    authorityGeneration: string
    nextObservationEpoch: () => number
  },
  ptyIncarnationId: string,
  reason: string
): RemoteForegroundEvidence {
  return {
    authorityGeneration: meta.authorityGeneration,
    observationEpoch: meta.nextObservationEpoch(),
    capturedAgeMs: 0,
    ptyId: meta.sessionId,
    ptyIncarnationId,
    verdict: 'unverifiable',
    reason
  }
}

function normalizeBasename(raw: string | null | undefined): string {
  if (!raw) {
    return ''
  }
  const trimmed = raw.trim().replace(/^["']|["']$/g, '')
  return (trimmed.split(/[\\/]/).pop() ?? trimmed).toLowerCase()
}

/** Emits live foreground argv strings for recognized agents or the exact foreground fallback executable (shell argv included so callers can tell script wrappers from prompts). */
export function selectLiveForegroundCommandLines(
  foreground: readonly ProcessTableRow[],
  recognizedRows: readonly ProcessTableRow[],
  fallbackProcess: string | null | undefined
): string[] | undefined {
  const source =
    recognizedRows.length > 0
      ? recognizedRows
      : (() => {
          const expectedFallback = normalizeBasename(fallbackProcess)
          if (!expectedFallback) {
            return []
          }
          return foreground.filter(
            (row) => normalizeBasename(getFirstCommandToken(row.command)) === expectedFallback
          )
        })()
  const commands: string[] = []
  for (const row of source) {
    if (
      NON_LIVE_STAT_RE.test(row.stat) ||
      row.command.trim().length === 0 ||
      row.command.length > MAX_FOREGROUND_COMMAND_LINE_CHARS ||
      unreadableArgvName(row.command) !== null
    ) {
      continue
    }
    commands.push(row.command)
    if (commands.length >= MAX_FOREGROUND_COMMAND_LINES) {
      break
    }
  }
  return commands.length > 0 ? commands : undefined
}

function collectDescendantRows(index: ProcessTableIndex, rootPid: number): ProcessTableRow[] {
  const result: ProcessTableRow[] = []
  const seen = new Set<number>([rootPid])
  const queue = [rootPid]
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const pid = queue[cursor]
    for (const child of index.childrenByPpid.get(pid) ?? []) {
      if (seen.has(child.pid)) {
        continue
      }
      seen.add(child.pid)
      result.push(child)
      queue.push(child.pid)
    }
  }
  return result
}
