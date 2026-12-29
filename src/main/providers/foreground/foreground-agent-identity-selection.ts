import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  isScriptWrapperRuntime,
  matchStepScriptTarget,
  resolveWrapperProbePrefixArgs,
  type StepScriptTarget
} from '#shared/agent-launch/catalog/agent-executable-identity'
import {
  recognizeAgentProcess,
  recognizeAgentProcessFromCommandLine,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { hasControllingTty } from '#shared/terminal/pty/native-process/posix-controlling-terminal'
import {
  normalizeProcessStartToken,
  splitForegroundCommandTokens
} from './foreground-process-executable-reader'

const SCRIPT_EXTENSION_RE = /\.(?:js|mjs|cjs|ts|mts|cts)$/i
const LIKELY_STEP_PATH_BOUNDARY_RE =
  /(?:^|[\s"'/\\])step(?:\.(?:js|mjs|cjs|ts|mts|cts))?(?=$|[\s"'])/i

export type ForegroundIdentityCandidate = {
  agent: TuiAgent
  pid: number
  /** Incarnation marker bound to this PID (POSIX startTime or Windows creationTimeMs). */
  startToken: string
  command: string
  /** Exact OS argv prefix through the wrapper script target (never agent args), when display text is imprecise. */
  exactArgv?: readonly string[]
}

export type ForegroundArgvReader = (pid: number) => Promise<readonly string[] | null>

type VerificationRowMatch<T> = { agent: TuiAgent; row: T; exactArgv?: readonly string[] }

/** Reject stopped, tracing-stop, zombie and dead states; scheduler churn remains live. */
export function isLiveProcessState(state: string): boolean {
  const head = state[0]
  return head !== undefined && /^[A-Za-z]$/.test(head) && !/[TtZXx]/.test(head)
}

export function matchesStepScriptArgv(
  tokens: readonly string[],
  target: StepScriptTarget
): boolean {
  return !!tokens[0] && matchStepScriptTarget(tokens[0], tokens.slice(1), target) !== null
}

export function matchVerificationAgentInCommandTokens(
  tokens: readonly string[],
  platform: NodeJS.Platform,
  stepScriptTarget?: StepScriptTarget
): TuiAgent | null {
  if (stepScriptTarget && matchesStepScriptArgv(tokens, stepScriptTarget)) {
    return 'step'
  }
  const commandLine = tokens.map((token) => `"${token.replace(/(["\\])/g, '\\$1')}"`).join(' ')
  return matchVerificationAgentInCommand(commandLine, platform)
}

export function matchVerificationAgentInCommand(
  command: string,
  platform: NodeJS.Platform,
  stepScriptTarget?: StepScriptTarget
): TuiAgent | null {
  if (
    stepScriptTarget &&
    matchesStepScriptArgv(splitForegroundCommandTokens(command, platform), stepScriptTarget)
  ) {
    return 'step'
  }
  const recognized = recognizeAgentProcessFromCommandLine(command)
  if (
    recognized &&
    isTuiAgent(recognized.agent) &&
    requiresVerifiedForegroundAgent(recognized.agent)
  ) {
    return recognized.agent
  }
  const tokens = splitForegroundCommandTokens(command, platform)
  const first = tokens[0]
  if (!first || !isScriptWrapperRuntime(first)) {
    return null
  }
  const scriptToken = resolveWrapperProbePrefixArgs(first, tokens.slice(1))?.at(-1)
  if (!scriptToken) {
    return null
  }
  const scriptBase = (scriptToken.split(/[\\/]/).pop() ?? '')
    .toLowerCase()
    .replace(SCRIPT_EXTENSION_RE, '')
  const scriptAgent = recognizeAgentProcess(scriptBase)?.agent
  return scriptAgent && isTuiAgent(scriptAgent) && requiresVerifiedForegroundAgent(scriptAgent)
    ? scriptAgent
    : null
}

export function hasLikelyStepPathBoundary(command: string, target?: StepScriptTarget): boolean {
  return (
    LIKELY_STEP_PATH_BOUNDARY_RE.test(command) ||
    (target !== undefined &&
      (command.includes(target.scriptPath) || command.includes(target.executablePath)))
  )
}

/** Drop agent arguments: only executable/wrapper tokens through the script target can prove identity. */
export function trimExactForegroundArgv(
  tokens: readonly string[],
  target?: StepScriptTarget
): readonly string[] | null {
  const first = tokens[0]
  if (!first) {
    return null
  }
  const args = tokens.slice(1)
  const wrapperPrefix =
    (target && matchStepScriptTarget(first, args, target)) ??
    resolveWrapperProbePrefixArgs(first, args)
  return wrapperPrefix ? [first, ...wrapperPrefix] : [first]
}

/** Compute ppid depths for flat rows, stopping on missing parents and PID cycles. */
export function withProcessDepths<Row extends { pid: number; ppid: number }>(
  rows: readonly Row[]
): (Row & { depth: number })[] {
  const byPid = new Map<number, Row>()
  for (const row of rows) {
    if (!byPid.has(row.pid)) {
      byPid.set(row.pid, row)
    }
  }
  return rows.map((row) => {
    let depth = 0
    let parent = row.ppid
    const seen = new Set([row.pid])
    while (!seen.has(parent)) {
      seen.add(parent)
      const ancestor = byPid.get(parent)
      if (!ancestor) {
        break
      }
      depth += 1
      parent = ancestor.ppid
    }
    return { ...row, depth }
  })
}

function selectUniqueVerificationMatch<T extends { command: string; depth?: number }>(
  matches: readonly VerificationRowMatch<T>[],
  platform: NodeJS.Platform,
  target?: StepScriptTarget,
  rejectDepthTies = false
): VerificationRowMatch<T> | null {
  // A pinned wrapper cannot prove exclusive ownership while another Step shares its input.
  if (target) {
    if (matches.length !== 1) {
      return null
    }
    const [only] = matches
    const tokens = only.exactArgv ?? splitForegroundCommandTokens(only.row.command, platform)
    return matchesStepScriptArgv(tokens, target) ? only : null
  }
  if (matches.length === 0 || new Set(matches.map((entry) => entry.agent)).size > 1) {
    return null
  }
  const sorted = [...matches].sort((a, b) => (b.row.depth ?? 0) - (a.row.depth ?? 0))
  const [best, runnerUp] = sorted
  if (!best) {
    return null
  }
  if (rejectDepthTies && runnerUp && (runnerUp.row.depth ?? 0) === (best.row.depth ?? 0)) {
    return null
  }
  return best
}

export function selectVerificationRow<T extends { pid: number; command: string; depth?: number }>(
  rows: readonly T[],
  platform: NodeJS.Platform,
  stepScriptTarget?: StepScriptTarget
): { agent: TuiAgent; row: T } | null {
  const matches = rows.flatMap((row) => {
    const agent = matchVerificationAgentInCommand(row.command, platform, stepScriptTarget)
    return agent ? [{ agent, row }] : []
  })
  const selected = selectUniqueVerificationMatch(matches, platform, stepScriptTarget)
  return selected ? { agent: selected.agent, row: selected.row } : null
}

/** POSIX selection confirms likely Step rows with exact OS argv; unreadable argv fails closed. */
export async function selectVerificationRowWithArgv<
  T extends { pid: number; command: string; depth?: number }
>(
  rows: readonly T[],
  platform: NodeJS.Platform,
  readArgv?: ForegroundArgvReader,
  stepScriptTarget?: StepScriptTarget
): Promise<VerificationRowMatch<T> | null> {
  if (platform !== 'linux' && platform !== 'darwin') {
    const selected = selectVerificationRow(rows, platform, stepScriptTarget)
    return selected ? { agent: selected.agent, row: selected.row } : null
  }
  const matches: VerificationRowMatch<T>[] = []
  for (const row of rows) {
    if (hasLikelyStepPathBoundary(row.command, stepScriptTarget)) {
      const raw = readArgv ? await readArgv(row.pid).catch(() => null) : null
      const exactArgv = raw ? trimExactForegroundArgv(raw, stepScriptTarget) : null
      if (!exactArgv) {
        return null
      }
      const agent = matchVerificationAgentInCommandTokens(exactArgv, platform, stepScriptTarget)
      if (agent) {
        matches.push({ agent, row, exactArgv })
      }
      continue
    }
    const agent = matchVerificationAgentInCommand(row.command, platform, stepScriptTarget)
    if (agent) {
      matches.push({ agent, row })
    }
  }
  return selectUniqueVerificationMatch(matches, platform, stepScriptTarget, true)
}

export type PosixForegroundSelection = {
  agent: TuiAgent
  candidate: ForegroundIdentityCandidate
  tty: string
  foregroundPgid: number
}

export async function selectPosixForegroundAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  platform: NodeJS.Platform,
  readArgv?: ForegroundArgvReader,
  stepScriptTarget?: StepScriptTarget
): Promise<PosixForegroundSelection | null> {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  const rootTty = root?.tty
  if (
    !root ||
    root.tpgid === undefined ||
    root.tpgid <= 0 ||
    !hasControllingTty(rootTty) ||
    !isLiveProcessState(root.stat)
  ) {
    return null
  }
  const foreground = [{ ...root, depth: 0 }, ...collectDescendantsFromIndex(index, rootPid)].filter(
    (row) =>
      row.pgid === root.tpgid &&
      row.tpgid === root.tpgid &&
      row.tty === rootTty &&
      isLiveProcessState(row.stat)
  )
  if (
    foreground.length === 0 ||
    foreground.some(
      (row) => row.command.trim().length === 0 || unreadableArgvName(row.command) !== null
    )
  ) {
    return null
  }
  const matched = await selectVerificationRowWithArgv(
    foreground,
    platform,
    readArgv,
    stepScriptTarget
  )
  if (!matched) {
    return null
  }
  const startToken = normalizeProcessStartToken(matched.row.startTime)
  if (!startToken) {
    return null
  }
  return {
    agent: matched.agent,
    candidate: {
      agent: matched.agent,
      pid: matched.row.pid,
      startToken,
      command: matched.row.command,
      ...(matched.exactArgv ? { exactArgv: matched.exactArgv } : {})
    },
    tty: rootTty,
    foregroundPgid: root.tpgid
  }
}

function sameExactArgv(left?: readonly string[], right?: readonly string[]): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right || left.length !== right.length) {
    return false
  }
  return left.every((token, index) => token === right[index])
}

export function sameForegroundCandidate(
  left: ForegroundIdentityCandidate,
  right: ForegroundIdentityCandidate
): boolean {
  return (
    left.agent === right.agent &&
    left.pid === right.pid &&
    left.startToken === right.startToken &&
    left.command === right.command &&
    sameExactArgv(left.exactArgv, right.exactArgv)
  )
}

export function samePosixSelection(
  left: PosixForegroundSelection,
  right: PosixForegroundSelection
): boolean {
  return (
    left.tty === right.tty &&
    left.foregroundPgid === right.foregroundPgid &&
    sameForegroundCandidate(left.candidate, right.candidate)
  )
}
