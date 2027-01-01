import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcess,
  recognizeCustomCliAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import {
  isClientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

const DEFAULT_ACTIVE_POLL_MS = 10_000
const DEFAULT_IDLE_BACKOFF_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000]
const DEFAULT_EVENT_DEBOUNCE_MS = 150
const DEFAULT_INCONCLUSIVE_GRACE_SCANS = 1

type TerminalProcessScanOutcome = 'active' | 'idle' | 'inconclusive'

type TerminalProcessAwakeMonitorDeps = {
  listLocalPtyIds: () => readonly string[]
  inspectPty: (ptyId: string, signal: AbortSignal) => Promise<TerminalProcessInspection>
  onActiveCountChanged: (activeCount: number) => void
  activePollMs?: number
  idleBackoffMs?: readonly number[]
  eventDebounceMs?: number
  maxInconclusiveGraceScans?: number
}

function isInteractiveAgentProcess(processName: string): boolean {
  const recognized = recognizeAgentProcess(processName)
  return (
    (recognized !== null && !GENERIC_PROCESS_NAME_AGENTS.has(recognized.agent)) ||
    recognizeCustomCliAgentProcess(processName) !== null
  )
}

function isWslHostProcess(processName: string): boolean {
  if (isWslShellName(processName)) {
    return true
  }
  const basename = processName
    .trim()
    .replace(/^["']|["']$/g, '')
    .replaceAll('\\', '/')
    .split('/')
    .pop()
    ?.toLowerCase()
  return basename === 'wslhost' || basename === 'wslhost.exe'
}

function classifyTerminalProcessInspection(
  inspection: TerminalProcessInspection
): TerminalProcessScanOutcome {
  if (isClientOnlyUnverifiableInspection(inspection)) {
    return 'inconclusive'
  }
  if (inspection.idleShellProven === true) {
    return 'idle'
  }
  const foreground = inspection.foregroundProcess?.trim() ?? ''
  if (foreground.length > 0 && !isShellProcess(foreground)) {
    // Windows cannot inspect processes inside a WSL guest; keep-awake must not hold indefinitely on idle WSL prompts.
    if (isWslHostProcess(foreground)) {
      return 'idle'
    }
    // Interactive agent CLIs keep helper children while idle at their prompt; Agent keep-awake owns them.
    return isInteractiveAgentProcess(foreground) ? 'idle' : 'active'
  }
  if (inspection.childProcessEvidence !== undefined) {
    if (inspection.childProcessEvidence === 'children') {
      return 'active'
    }
    return inspection.childProcessEvidence === 'no-children' ? 'idle' : 'inconclusive'
  }
  return inspection.hasChildProcesses === true ? 'active' : 'idle'
}

/** True when an inspected local terminal is running an active non-agent command or child process. */
export function hasActiveTerminalProcess(inspection: TerminalProcessInspection): boolean {
  return classifyTerminalProcessInspection(inspection) === 'active'
}

/** Watches registered local terminals while opt-in terminal keep-awake is enabled; completely idle when off or empty. */
export class TerminalProcessAwakeMonitor {
  private readonly activePollMs: number
  private readonly idleBackoffMs: readonly number[]
  private readonly eventDebounceMs: number
  private readonly maxInconclusiveGraceScans: number
  private readonly activePtyIds = new Set<string>()
  private readonly inconclusiveRetryCounts = new Map<string, number>()
  private readonly exitedDuringScan = new Set<string>()
  private enabled = false
  private disposed = false
  private scanning = false
  private rescanRequested = false
  private generation = 0
  private idleStep = 0
  private lastReportedCount = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlightAbort: AbortController | null = null

  constructor(private readonly deps: TerminalProcessAwakeMonitorDeps) {
    this.activePollMs = deps.activePollMs ?? DEFAULT_ACTIVE_POLL_MS
    this.idleBackoffMs =
      deps.idleBackoffMs && deps.idleBackoffMs.length > 0
        ? deps.idleBackoffMs
        : DEFAULT_IDLE_BACKOFF_MS
    this.eventDebounceMs = deps.eventDebounceMs ?? DEFAULT_EVENT_DEBOUNCE_MS
    this.maxInconclusiveGraceScans = Math.max(
      0,
      Math.floor(deps.maxInconclusiveGraceScans ?? DEFAULT_INCONCLUSIVE_GRACE_SCANS)
    )
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed || this.enabled === enabled) {
      return
    }
    this.enabled = enabled
    this.generation += 1
    this.abortInFlight()
    this.clearTimer()
    this.rescanRequested = false
    this.idleStep = 0
    if (!enabled) {
      this.activePtyIds.clear()
      this.inconclusiveRetryCounts.clear()
      this.exitedDuringScan.clear()
      this.publishCount(0)
      return
    }
    if (this.deps.listLocalPtyIds().length === 0) {
      this.activePtyIds.clear()
      this.inconclusiveRetryCounts.clear()
      this.publishCount(0)
      return
    }
    void this.runScan()
  }

  noteTerminalsChanged(): void {
    if (this.disposed || !this.enabled) {
      return
    }
    const liveIds = new Set(this.deps.listLocalPtyIds())
    for (const ptyId of this.activePtyIds) {
      if (!liveIds.has(ptyId)) {
        this.activePtyIds.delete(ptyId)
        this.inconclusiveRetryCounts.delete(ptyId)
        if (this.scanning) {
          this.exitedDuringScan.add(ptyId)
        }
      }
    }
    for (const ptyId of this.inconclusiveRetryCounts.keys()) {
      if (!liveIds.has(ptyId)) {
        this.inconclusiveRetryCounts.delete(ptyId)
      }
    }
    this.publishCount(this.activePtyIds.size)
    if (liveIds.size === 0) {
      this.generation += 1
      this.abortInFlight()
      this.clearTimer()
      this.rescanRequested = false
      return
    }
    this.idleStep = 0
    this.scheduleSoon()
  }

  noteTerminalActivity(ptyId?: string): void {
    if (this.disposed || !this.enabled) {
      return
    }
    const liveIds = this.deps.listLocalPtyIds()
    if (liveIds.length === 0) {
      this.clearTimer()
      return
    }
    if (ptyId !== undefined && !liveIds.includes(ptyId)) {
      return
    }
    this.idleStep = 0
    this.scheduleSoon()
  }

  noteTerminalExited(ptyId: string): void {
    if (this.scanning) {
      this.exitedDuringScan.add(ptyId)
    }
    this.inconclusiveRetryCounts.delete(ptyId)
    if (this.activePtyIds.delete(ptyId)) {
      this.publishCount(this.activePtyIds.size)
    }
    if (!this.disposed && this.enabled && this.deps.listLocalPtyIds().length === 0) {
      this.generation += 1
      this.abortInFlight()
      this.clearTimer()
      this.rescanRequested = false
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.enabled = false
    this.generation += 1
    this.abortInFlight()
    this.clearTimer()
    this.rescanRequested = false
    this.activePtyIds.clear()
    this.inconclusiveRetryCounts.clear()
    this.exitedDuringScan.clear()
    this.publishCount(0)
  }

  private scheduleSoon(): void {
    if (this.scanning) {
      this.rescanRequested = true
      return
    }
    this.scheduleTimer(this.eventDebounceMs)
  }

  private scheduleTimer(delayMs: number): void {
    if (this.disposed || !this.enabled) {
      return
    }
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.runScan()
    }, delayMs)
    if (typeof this.timer.unref === 'function') {
      this.timer.unref()
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private abortInFlight(): void {
    if (this.inFlightAbort) {
      this.inFlightAbort.abort()
      this.inFlightAbort = null
    }
  }

  private publishCount(count: number): void {
    if (count === this.lastReportedCount) {
      return
    }
    this.lastReportedCount = count
    this.deps.onActiveCountChanged(count)
  }

  private async runScan(): Promise<void> {
    if (this.disposed || !this.enabled) {
      return
    }
    if (this.scanning) {
      this.rescanRequested = true
      return
    }
    this.clearTimer()
    const ptyIds = [...new Set(this.deps.listLocalPtyIds())]
    if (ptyIds.length === 0) {
      this.activePtyIds.clear()
      this.inconclusiveRetryCounts.clear()
      this.publishCount(0)
      return
    }
    this.scanning = true
    this.rescanRequested = false
    this.exitedDuringScan.clear()
    const scanGeneration = this.generation
    const abortController = new AbortController()
    this.inFlightAbort = abortController
    let results: readonly (readonly [string, TerminalProcessScanOutcome])[]
    try {
      results = await Promise.all(
        ptyIds.map(async (ptyId): Promise<readonly [string, TerminalProcessScanOutcome]> => {
          try {
            const inspection = await this.deps.inspectPty(ptyId, abortController.signal)
            return [ptyId, classifyTerminalProcessInspection(inspection)]
          } catch {
            return [ptyId, 'inconclusive']
          }
        })
      )
    } finally {
      if (this.inFlightAbort === abortController) {
        this.inFlightAbort = null
      }
      this.scanning = false
    }
    if (this.disposed || !this.enabled) {
      return
    }
    if (this.generation !== scanGeneration) {
      this.exitedDuringScan.clear()
      if (this.rescanRequested && this.deps.listLocalPtyIds().length > 0) {
        this.rescanRequested = false
        this.idleStep = 0
        void this.runScan()
      } else {
        this.rescanRequested = false
      }
      return
    }
    const stillLive = new Set(this.deps.listLocalPtyIds())
    this.applyScanResults(results, stillLive)
    this.exitedDuringScan.clear()
    this.publishCount(this.activePtyIds.size)
    if (stillLive.size > 0) {
      this.scheduleNextScan()
    }
  }

  private applyScanResults(
    results: readonly (readonly [string, TerminalProcessScanOutcome])[],
    stillLive: ReadonlySet<string>
  ): void {
    const previousActive = new Set(this.activePtyIds)
    this.activePtyIds.clear()
    for (const ptyId of this.inconclusiveRetryCounts.keys()) {
      if (!stillLive.has(ptyId) || this.exitedDuringScan.has(ptyId)) {
        this.inconclusiveRetryCounts.delete(ptyId)
      }
    }
    for (const [ptyId, outcome] of results) {
      if (!stillLive.has(ptyId) || this.exitedDuringScan.has(ptyId)) {
        this.inconclusiveRetryCounts.delete(ptyId)
        continue
      }
      if (outcome === 'active') {
        this.inconclusiveRetryCounts.delete(ptyId)
        this.activePtyIds.add(ptyId)
        continue
      }
      if (outcome === 'idle') {
        this.inconclusiveRetryCounts.delete(ptyId)
        continue
      }
      // Never start a hold from an inconclusive read; retain already-active holds for a bounded grace window.
      if (!previousActive.has(ptyId)) {
        this.inconclusiveRetryCounts.delete(ptyId)
        continue
      }
      const nextCount = (this.inconclusiveRetryCounts.get(ptyId) ?? 0) + 1
      if (nextCount <= this.maxInconclusiveGraceScans) {
        this.inconclusiveRetryCounts.set(ptyId, nextCount)
        this.activePtyIds.add(ptyId)
      } else {
        this.inconclusiveRetryCounts.delete(ptyId)
      }
    }
  }

  private scheduleNextScan(): void {
    if (this.rescanRequested) {
      this.rescanRequested = false
      this.idleStep = 0
      this.scheduleTimer(this.eventDebounceMs)
      return
    }
    if (this.activePtyIds.size > 0) {
      this.idleStep = 0
      this.scheduleTimer(this.activePollMs)
      return
    }
    const nextDelay = this.idleBackoffMs[Math.min(this.idleStep, this.idleBackoffMs.length - 1)]
    this.idleStep = Math.min(this.idleStep + 1, this.idleBackoffMs.length - 1)
    this.scheduleTimer(nextDelay)
  }
}
