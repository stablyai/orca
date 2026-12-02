import { holdHostSleepWatch, markHostSleep, type HostSleepMark } from '../../power/host-sleep-gap'

/** One pane's terminal model-wait stopwatch, kept by the hook server between its timer's runs. */
export type PaneModelWait = {
  paneKey: string
  tools: Set<string>
  since: number
  quietFrom: number
  /** Taken when `quietFrom` was last set; its due time is never, so only sleep evidence counts. */
  quietMark: HostSleepMark
  /** Held only while a lead tool is open, the one state whose silence is timed across sleep. */
  releaseSleepWatch?: () => void
  /** The stretch (its `since`) whose quiet tool is already in mail. */
  quietReportedSince?: number
  turnKey: string
  /** The lead's Claude session: a nested `claude -p` in its Bash tool shares the pane key. */
  session?: string
  transcriptPath?: string
  /** The stretch (its `since`) whose transcript was read. */
  transcriptReadSince?: number
  /** Disposer for this pane's recorded model-wait stall entry, if any. */
  clearStall?: () => void
}

export function newPaneModelWait(paneKey: string, now: number): PaneModelWait {
  return {
    paneKey,
    tools: new Set<string>(),
    since: now,
    quietFrom: now,
    quietMark: markHostSleep(Number.POSITIVE_INFINITY),
    turnKey: `${paneKey}:${now}`
  }
}

export function endPaneModelWait(wait: PaneModelWait | undefined): void {
  clearWaitStall(wait)
  wait?.releaseSleepWatch?.()
}

export function holdSleepWatchForTools(wait: PaneModelWait): void {
  if (wait.tools.size > 0) {
    wait.releaseSleepWatch ??= holdHostSleepWatch()
  } else {
    wait.releaseSleepWatch?.()
    wait.releaseSleepWatch = undefined
  }
}

export function clearWaitStall(wait: PaneModelWait | undefined): void {
  const clear = wait?.clearStall
  if (clear) {
    wait.clearStall = undefined
    clear()
  }
}

export function restartStretch(wait: PaneModelWait, now: number): void {
  wait.since = now
  restartQuiet(wait, now)
}

export function restartQuiet(wait: PaneModelWait, now: number): void {
  wait.quietFrom = now
  wait.quietMark = markHostSleep(Number.POSITIVE_INFINITY)
}
