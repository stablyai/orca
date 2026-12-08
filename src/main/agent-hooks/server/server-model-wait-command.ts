import {
  classifyWorkerWait,
  resolveCommandTimeoutMs,
  type SilenceSleepTracker
} from '../../runtime/orchestration/workers/turn-stops/worker-command-deadline-policy'
import type { TerminalModelWait } from './server-model-wait'

export type TerminalCommandWait = {
  waitKey: string
  commands: readonly string[]
  deadlineMs: number
  waitStartedAt: number
  awakeElapsedMs: number
  sleptNowMs: number
  firstDeadline?: { at: number; sleptAt: number }
  onFirstDeadline: (record: { at: number; sleptAt: number }) => void
  onDone: () => void
}

export type RunningTerminalTool = {
  id: string
  label?: string
  timeoutMs?: number
  startedAt: number
}

export type TerminalCommandWaitState = {
  paneKey: string
  tools: Map<string, RunningTerminalTool>
  since: number
  sleptAtStart: number
  turnKey: string
  firstDeadlines: Map<string, { at: number; sleptAt: number }>
  completedWaits: Set<string>
}

export function clearWaitStall(wait: { clearStall?: () => void } | undefined): void {
  const clear = wait?.clearStall
  if (clear) {
    wait.clearStall = undefined
    clear()
  }
}

export function createTerminalWaitState(
  paneKey: string,
  now: number,
  sleptAtStart: number
): TerminalCommandWaitState {
  return {
    paneKey,
    tools: new Map<string, RunningTerminalTool>(),
    since: now,
    sleptAtStart,
    turnKey: `${paneKey}:${now}`,
    firstDeadlines: new Map(),
    completedWaits: new Set()
  }
}

export function updateTerminalWaitTools(
  wait: TerminalCommandWaitState,
  batchingPanes: Set<string>,
  name: string,
  now: number,
  event: { toolUseId?: string; toolName?: string; toolInput?: string },
  toolInfo?: { label?: string; timeoutMs?: number }
): void {
  if (name === 'UserPromptSubmit') {
    wait.tools.clear()
    wait.turnKey = `${wait.paneKey}:${now}`
  } else if (name === 'PreToolUse') {
    const id = event.toolUseId ?? ''
    const label = toolInfo?.label ?? event.toolInput ?? event.toolName
    const timeoutMs = toolInfo?.timeoutMs ?? resolveCommandTimeoutMs(undefined, event.toolInput)
    wait.tools.set(id, {
      id,
      ...(label ? { label } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      startedAt: now
    })
  } else if (name === 'PostToolUse' || name === 'PostToolUseFailure') {
    if (event.toolUseId === undefined) {
      wait.tools.clear()
    } else {
      wait.tools.delete(event.toolUseId)
    }
  } else if (name === 'PostToolBatch') {
    wait.tools.clear()
    batchingPanes.add(wait.paneKey)
  }
}

export function readRawToolInfo(body: unknown): { label?: string; timeoutMs?: number } {
  if (typeof body !== 'object' || body === null) {
    return {}
  }
  const toolInput = 'tool_input' in body ? body.tool_input : undefined
  const toolName =
    'tool_name' in body && typeof body.tool_name === 'string' ? body.tool_name : undefined
  const rawCommand =
    typeof toolInput === 'object' && toolInput !== null && 'command' in toolInput
      ? typeof toolInput.command === 'string' && toolInput.command.trim()
        ? toolInput.command.trim()
        : undefined
      : undefined
  const timeoutMs = resolveCommandTimeoutMs(toolInput, rawCommand)
  const label = rawCommand ?? toolName
  return {
    ...(label ? { label } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {})
  }
}

export type PreparedTerminalCommandWait =
  | { kind: 'done' }
  | { kind: 'wait'; remainingMs: number }
  | { kind: 'fire'; wait: TerminalCommandWait; rearmMs: number }

export function prepareTerminalCommandWait(
  wait: TerminalCommandWaitState,
  now: number,
  sleepTracker: SilenceSleepTracker
): PreparedTerminalCommandWait {
  const sleptNow = sleepTracker.sleptMs(now)
  const awakeElapsed = Math.max(0, now - wait.since - Math.max(0, sleptNow - wait.sleptAtStart))
  const waitAnchor = `term-cmd:${[...wait.tools.keys()].sort().join(',')}`
  const classification = classifyWorkerWait({
    agent: 'claude',
    turn: 'open',
    turnKey: wait.turnKey,
    waitStartedAt: wait.since,
    waitAnchor,
    foregroundCommands: [...wait.tools.values()],
    backgroundCommands: []
  })
  if (classification.kind !== 'command' || wait.completedWaits.has(classification.waitKey)) {
    return { kind: 'done' }
  }
  const first = wait.firstDeadlines.get(classification.waitKey)
  const remaining = first
    ? classification.deadlineMs -
      Math.max(0, now - first.at - Math.max(0, sleptNow - first.sleptAt))
    : classification.deadlineMs - awakeElapsed
  if (remaining > 0) {
    return { kind: 'wait', remainingMs: remaining }
  }
  return {
    kind: 'fire',
    rearmMs: classification.deadlineMs,
    wait: {
      waitKey: classification.waitKey,
      commands: classification.commands.map((c) => c.label ?? c.id),
      deadlineMs: classification.deadlineMs,
      waitStartedAt: wait.since,
      awakeElapsedMs: awakeElapsed,
      sleptNowMs: sleptNow,
      firstDeadline: first,
      onFirstDeadline: (record) => wait.firstDeadlines.set(classification.waitKey, record),
      onDone: () => wait.completedWaits.add(classification.waitKey)
    }
  }
}

export async function runTerminalCommandWait(args: {
  paneKey: string
  wait: TerminalCommandWaitState
  now: number
  sleepTracker: SilenceSleepTracker
  isCurrent: () => boolean
  onToolSeenRunning: () => void
  check?: (paneKey: string, wait: TerminalModelWait) => Promise<boolean>
  rearm: (delayMs: number) => void
  end: () => void
}): Promise<void> {
  const prepared = prepareTerminalCommandWait(args.wait, args.now, args.sleepTracker)
  if (prepared.kind === 'done') {
    return
  }
  if (prepared.kind === 'wait') {
    args.rearm(prepared.remainingMs)
    return
  }
  const { since } = args.wait
  const keep = args.check
    ? await args
        .check(
          args.paneKey,
          buildTerminalCommandModelWait(
            args.wait,
            since,
            prepared.wait,
            () => args.isCurrent() && args.wait.since === since,
            args.onToolSeenRunning
          )
        )
        .catch(() => false)
    : false
  if (!args.isCurrent()) {
    return
  }
  if (keep && !args.wait.completedWaits.has(prepared.wait.waitKey)) {
    args.rearm(prepared.rearmMs)
  } else if (!keep) {
    args.end()
  }
}

export function buildTerminalCommandModelWait(
  wait: TerminalCommandWaitState,
  since: number,
  commandWait: TerminalCommandWait,
  stillWaiting: () => boolean,
  toolSeenRunning: () => void
): TerminalModelWait {
  return {
    since,
    turnKey: wait.turnKey,
    toolMaybeOpen: true,
    stillWaiting,
    toolSeenRunning,
    firstTranscriptLook: () => false,
    commandWait
  }
}
