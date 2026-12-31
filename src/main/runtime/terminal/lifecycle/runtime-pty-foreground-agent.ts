import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import {
  recognizeAgentProcess,
  recognizeCustomCliAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isShellInFront } from '../input/terminal-command-paint-record'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { FOREGROUND_AGENT_CACHE_TTL_MS } from '../../../daemon/pty-subprocess/pty-foreground-tracker-types'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type {
  PtyForegroundAgentRefresh,
  PtyForegroundProcessRead,
  PtyForegroundProcessReadEntry
} from './pty-foreground-observation-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type Dependencies = {
  getController(): RuntimePtyController | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | null
  touchSnapshot(ptyId: string): void
  /** Drops the PTY's idle when it came from the ready screen of an agent other than `inFront`. */
  releaseScreenIdle(ptyId: string, inFront: TerminalAgent | null): void
  finishDelayedSnapshot(ptyId: string, changed: boolean): void
  /** Main's attach of a surviving session, while in flight; it can restore the launch's agent. */
  pendingAttach(ptyId: string): Promise<unknown> | undefined
  /** Whether the program in front turned bracketed paste on; undefined when main cannot tell. */
  takesPaste(ptyId: string): Promise<boolean | undefined>
}

const NATIVE_CLAUDE_VERSION_NAME = /^\d+\.\d+\.\d+$/
// An agent can run inside these without showing in this host's process tree.
const AGENT_HIDING_PROCESS_NAME =
  /(?:^|[\\/])(?:tmux(?:: client)?|screen(?:-[\d.]+)?|tmate|dtach|abduco|zellij|ssh|mosh-client|docker|podman|wsl|kiro-cli-term)(?:\.exe)?$/i
// Main attaches 4 surviving sessions at a time; past this a stuck attach no longer delays the scan.
const PENDING_ATTACH_WAIT_MS = 10_000

// A markerless shell (notably cmd /K) is also in front before the command starts.
// A name alone cannot prove exit: wait for the host to confirm the shell is alone.
async function customCliReturnedToShell(
  ptyId: string,
  launch: NonNullable<RuntimePtyWorktreeRecord['customCliLaunch']>,
  read: PtyForegroundProcessRead
): Promise<boolean> {
  if (!read.process) {
    return false
  }
  if (!isShellProcess(read.process.replace(/^-/, ''))) {
    launch.sawProgram = true
    return false
  }
  if (!launch.sawProgram) {
    return false
  }
  try {
    const proof = read.controller.confirmShellForeground?.(ptyId)
    if (!proof) {
      return false
    }
    const result = await withTimeoutResult(proof, TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS)
    return result.ok && result.value === true
  } catch {
    return false
  }
}

export class RuntimePtyForegroundAgent {
  private readonly customCliFinishes = new WeakMap<RuntimePtyWorktreeRecord, number>()
  private readonly refreshes = new Map<string, PtyForegroundAgentRefresh>()
  private readonly reads = new Map<string, PtyForegroundProcessReadEntry>()
  private readonly delayedTitles = new Map<string, number>()
  private readonly identifies = new Map<string, Promise<TerminalAgent | null>>()
  // A scan's recognized agent for a version name holds while that name stays in the foreground.
  private readonly confirmedByPtyId = new Map<
    string,
    { foregroundName: string; agent: TerminalAgent }
  >()
  // Dropped when a load() read or forget() supersedes the PTY's foreground, so an older scan cannot write.
  // Identify reads never write foregroundAgent, so they leave a running scan's answer standing.
  private readonly foregroundEpochs = new Map<string, object>()

  constructor(private readonly deps: Dependencies) {}

  /** A CLI can forward a nested shell's finish mark while it still owns the terminal. */
  async finishCustomCli(ptyId: string, sequence: number): Promise<void> {
    const pty = this.deps.getPty(ptyId)
    const launch = pty?.customCliLaunch
    if (!pty || !launch) {
      return
    }
    const controller = this.deps.getController()
    this.customCliFinishes.set(pty, sequence)
    const current = () =>
      this.customCliFinishes.get(pty) === sequence &&
      this.deps.getPty(ptyId) === pty &&
      pty.customCliLaunch === launch &&
      this.deps.getController() === controller
    // SSH and WSL can report the relay rather than the command. Keep trusting their marks.
    if (controller && !pty.connectionId && !pty.isWsl) {
      const foreground = async () => {
        const pending = this.read(ptyId, sequence)
        if (!pending) {
          return null
        }
        const result = await withTimeoutResult(pending, TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS)
        return result.ok ? result.value.process?.replace(/^-/, '') : null
      }
      const name = await foreground()
      if (!current()) {
        return
      }
      if (name && !isShellProcess(name)) {
        launch.sawProgram = true
        // A quick exit can leave the old name cached through the finish mark itself.
        await new Promise((resolve) => setTimeout(resolve, FOREGROUND_AGENT_CACHE_TTL_MS + 1))
        const fresh = current() && (await foreground())
        if (!fresh || !isShellProcess(fresh)) {
          return
        }
      }
    }
    if (current()) {
      delete pty.customCliLaunch
      this.deps.touchSnapshot(ptyId)
    }
  }

  read(ptyId: string, afterTitle = 0): Promise<PtyForegroundProcessRead> | null {
    const controller = this.deps.getController()
    if (!controller) {
      return null
    }
    const pending = this.reads.get(ptyId)
    if (pending?.controller === controller && pending.startedAfterTitleObservation >= afterTitle) {
      return pending.promise
    }
    if (pending?.controller === controller) {
      return pending.promise.then(
        () => this.read(ptyId, afterTitle) ?? { controller, process: null, available: false }
      )
    }
    const unavailable: PtyForegroundProcessRead = { controller, process: null, available: false }
    let processRead: Promise<string | null>
    try {
      processRead = Promise.resolve(controller.getForegroundProcess(ptyId))
    } catch {
      const entry: PtyForegroundProcessReadEntry = {
        controller,
        startedAfterTitleObservation: afterTitle,
        promise: Promise.resolve(unavailable)
      }
      entry.promise = entry.promise.finally(() => this.deleteRead(ptyId, entry))
      this.reads.set(ptyId, entry)
      return entry.promise
    }
    let entry: PtyForegroundProcessReadEntry
    const promise = processRead
      .then((process) => ({ controller, process, available: true }))
      .catch(() => unavailable)
      .finally(() => this.deleteRead(ptyId, entry))
    entry = { controller, startedAfterTitleObservation: afterTitle, promise }
    this.reads.set(ptyId, entry)
    return entry.promise
  }

  refresh(ptyId: string, afterTitle = 0): Promise<boolean> {
    const pending = this.refreshes.get(ptyId)
    if (pending) {
      pending.requestedAfterTitleObservation = Math.max(
        pending.requestedAfterTitleObservation,
        afterTitle
      )
      return pending.promise
    }
    const entry: PtyForegroundAgentRefresh = {
      promise: Promise.resolve(false),
      startedAfterTitleObservation: afterTitle,
      requestedAfterTitleObservation: afterTitle
    }
    entry.promise = (async () => {
      let changed = false
      // A title after this load started can name a newer foreground, even when this load changed it.
      do {
        entry.startedAfterTitleObservation = entry.requestedAfterTitleObservation
        changed = (await this.load(ptyId, entry.startedAfterTitleObservation)) || changed
      } while (entry.requestedAfterTitleObservation > entry.startedAfterTitleObservation)
      return changed
    })().finally(() => {
      if (this.refreshes.get(ptyId) === entry) {
        this.refreshes.delete(ptyId)
      }
    })
    this.refreshes.set(ptyId, entry)
    return entry.promise
  }

  /**
   * Null when launch, foreground, or command evidence owns the pane, or `isCandidate` declines; resolves undefined only on timeout.
   * Not stored on the pty: a dialog declined before any title would leave no title transition to clear it.
   */
  identifyUnowned(
    ptyId: string,
    isCandidate: () => boolean
  ): Promise<TerminalAgent | null | undefined> | null {
    const pty = this.deps.getPty(ptyId)
    if (
      !pty ||
      (pty.launchAgent ?? pty.foregroundAgent ?? pty.launchCommandAgent) ||
      !isCandidate()
    ) {
      return null
    }
    let pending = this.identifies.get(ptyId)
    if (!pending) {
      pending = this.identifyForeground(ptyId).finally(() => this.identifies.delete(ptyId))
      this.identifies.set(ptyId, pending)
    }
    return withTimeoutResult(pending, TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS).then((result) =>
      result.ok ? result.value : undefined
    )
  }

  getPending(ptyId: string, afterTitle: number): Promise<boolean> | undefined {
    return this.refreshes.has(ptyId) ? this.refresh(ptyId, afterTitle) : undefined
  }

  getReads(): ReadonlyMap<string, PtyForegroundProcessReadEntry> {
    return this.reads
  }

  delaySnapshot(ptyId: string, titleAt: number, refresh: Promise<boolean>): void {
    this.delayedTitles.set(ptyId, titleAt)
    void refresh.then((changed) => {
      if (this.delayedTitles.get(ptyId) !== titleAt) {
        return
      }
      this.delayedTitles.delete(ptyId)
      this.deps.finishDelayedSnapshot(ptyId, changed)
    })
  }

  hasDelayedSnapshot(ptyId: string): boolean {
    return this.delayedTitles.has(ptyId)
  }

  forget(ptyId: string): void {
    this.delayedTitles.delete(ptyId)
    this.confirmedByPtyId.delete(ptyId)
    this.foregroundEpochs.delete(ptyId)
  }

  private async load(ptyId: string, afterTitle: number): Promise<boolean> {
    const controller = this.deps.getController()
    const pty = this.deps.getPty(ptyId)
    if (!controller || !pty?.connected || pty.launchAgent) {
      return false
    }
    const custom = pty.customCliLaunch
    const result = await this.read(ptyId, afterTitle)
    if (!result || result.controller !== this.deps.getController() || !result.available) {
      return false
    }
    const returned =
      custom &&
      !pty.connectionId &&
      !pty.isWsl &&
      (await customCliReturnedToShell(ptyId, custom, result))
    const { agent, superseded } = await this.agentOfRead(ptyId, result, { supersedesScan: true })
    // The confirm scan awaits: a launch, disconnect or forget() in the meantime owns the pane instead.
    if (
      superseded ||
      result.controller !== this.deps.getController() ||
      this.deps.getPty(ptyId) !== pty ||
      !pty.connected ||
      pty.launchAgent
    ) {
      return false
    }
    const cleared = returned && pty.customCliLaunch === custom
    if (cleared) {
      delete pty.customCliLaunch
    }
    const changed = pty.foregroundAgent !== agent
    if (!changed && !cleared) {
      return false
    }
    pty.foregroundAgent = agent
    this.deps.touchSnapshot(ptyId)
    if (changed) {
      this.deps.releaseScreenIdle(ptyId, agent)
    }
    return true
  }

  /** The agent now in the PTY's foreground, whoever launched it. */
  async identifyForeground(ptyId: string): Promise<TerminalAgent | null> {
    const controller = this.deps.getController()
    const pty = this.deps.getPty(ptyId)
    if (!controller || !pty?.connected) {
      return null
    }
    const result = await this.read(ptyId)
    if (!result || result.controller !== this.deps.getController() || !result.available) {
      return null
    }
    return (await this.agentOfRead(ptyId, result, { supersedesScan: false })).agent
  }

  /** The agent a foreground read names; a native Claude's version name is confirmed by one scan
   *  unless the pane's launch names Claude. `superseded`: a newer load() read or forget() overtook the scan. */
  private async agentOfRead(
    ptyId: string,
    result: PtyForegroundProcessRead,
    { supersedesScan }: { supersedesScan: boolean }
  ): Promise<{ agent: TerminalAgent | null; superseded: boolean }> {
    const foregroundName = result.process
    const agent = recognizeAgentProcess(foregroundName)?.agent ?? null
    const confirmed = this.confirmedByPtyId.get(ptyId)
    // Native Claude's p_comm is its versions/<semver> binary; only a process-table scan reads its argv.
    if (agent || !foregroundName || !NATIVE_CLAUDE_VERSION_NAME.test(foregroundName)) {
      // The tracker names `claude` for a second after a scan; that agrees with, not replaces, the scan.
      if (!agent || agent !== confirmed?.agent) {
        this.confirmedByPtyId.delete(ptyId)
        if (supersedesScan) {
          this.foregroundEpochs.delete(ptyId)
        }
      }
      return { agent, superseded: false }
    }
    if (confirmed?.foregroundName === foregroundName) {
      return { agent: confirmed.agent, superseded: false }
    }
    // Windows native Claude is claude.exe (recognized by name), and confirm there forces a full scan.
    if (process.platform === 'win32') {
      return { agent: null, superseded: false }
    }
    const epoch = this.foregroundEpochs.get(ptyId) ?? {}
    this.foregroundEpochs.set(ptyId, epoch)
    // A surviving session's attach restores the agent Orca launched in it, which then needs no scan.
    const attach = this.deps.pendingAttach(ptyId)
    if (attach) {
      await withTimeoutResult(attach, PENDING_ATTACH_WAIT_MS)
    }
    if (this.deps.getPty(ptyId)?.launchAgent === 'claude') {
      return { agent: 'claude', superseded: this.foregroundEpochs.get(ptyId) !== epoch }
    }
    const confirmedAgent =
      recognizeAgentProcess(await this.confirm(result.controller, ptyId))?.agent ?? null
    const superseded = this.foregroundEpochs.get(ptyId) !== epoch
    if (result.controller !== this.deps.getController()) {
      return { agent: null, superseded }
    }
    // Only a recognized agent is kept, so a "not an agent" verdict is rescanned on the next dialog.
    if (confirmedAgent && !superseded) {
      this.confirmedByPtyId.set(ptyId, { foregroundName, agent: confirmedAgent })
    }
    return { agent: confirmedAgent, superseded }
  }

  /** False whenever an agent could be in front, also when the host cannot tell in time. */
  async provesNoAgentInFront(ptyId: string): Promise<boolean> {
    const pty = this.deps.getPty(ptyId)
    const controller = this.deps.getController()
    // A launched agent may still be starting behind its shell, and Windows cannot see into WSL.
    const agentLaunched =
      pty?.launchAgent || pty?.customCliLaunch || (pty?.launchCommandAgent && !isShellInFront(pty))
    if (!pty || !controller || agentLaunched || pty.isWsl) {
      return false
    }
    const read = await withTimeoutResult(
      this.confirm(controller, ptyId).then(async (name) => ({
        name: name ?? '',
        takesPaste: await this.deps.takesPaste(ptyId)
      })),
      TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS
    )
    if (!read.ok) {
      return false
    }
    const { name, takesPaste } = read.value
    return (
      name !== '' &&
      !NATIVE_CLAUDE_VERSION_NAME.test(name) &&
      recognizeAgentProcess(name) === null &&
      recognizeCustomCliAgentProcess(name) === null &&
      !AGENT_HIDING_PROCESS_NAME.test(name) &&
      // Windows and Kiro's relay can name the shell while a command runs in it. Any other program can
      // wrap an agent, but agents turn bracketed paste on, also through a remote session.
      (isShellProcess(name) ? isShellInFront(pty) : takesPaste === false)
    )
  }

  private async confirm(controller: RuntimePtyController, ptyId: string): Promise<string | null> {
    try {
      return (await controller.confirmForegroundProcess?.(ptyId)) ?? null
    } catch {
      return null
    }
  }

  private deleteRead(ptyId: string, entry: PtyForegroundProcessReadEntry): void {
    if (this.reads.get(ptyId) === entry) {
      this.reads.delete(ptyId)
    }
  }
}
