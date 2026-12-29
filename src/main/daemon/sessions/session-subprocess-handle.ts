import type { StepScriptTarget } from '#shared/agent-launch/catalog/agent-executable-identity'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { PosixIdlePtyGuard } from '../../pty/process-retirement/idle-pty-teardown-refusal'
import type { PtyForegroundGroupReader } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-contract'
import type { TerminalForegroundSample } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { PtyChildProcessVerdict } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

import type { JobTerminationOutcome } from '../../windows/windows-pty-job'

export type ForegroundAgentIdentity = {
  processName: string
  pid: number
  identifiedAt: number
  creationTimeMs?: number
}

export type ChildProcessVerdictRead = PtyChildProcessVerdict | Promise<PtyChildProcessVerdict>

export type RustPtySubprocessMeta = {
  readonly ptyId: number
  readonly pid: number
  readonly ptsName?: string
  readonly hasJob: boolean
  readonly usesSystemConpty: boolean
  readonly shellPath: string
  readonly shellCwd: string
  readonly shellPathEnv?: string
  readonly reportsChildExitStatus: boolean
  readonly startupCommandDeliveredInShellArgs: boolean
  readonly getCellSize?: () => PtyCellSize | undefined
  readonly getUtf8Carry: () => Buffer
  readonly getForegroundProcessGroup: () => number | null | undefined
  readonly detachLocally: () => void
}

export type SubprocessHandle = {
  /** Present only for sessions backed by the Rust PTY host (`orca-terminal-host`). */
  readonly rustPtyMeta?: RustPtySubprocessMeta
  /** Detach listeners/resources without killing the underlying PTY (used after live handover). */
  detachWithoutKilling?(): void
  observeForeground?(stepScriptTarget?: StepScriptTarget): Promise<TerminalForegroundSample>
  pid: number
  processNameIsSpawnFile?: boolean
  /** The job-control shell is the root's only child (macOS login(1) wrapper), not the root itself. */
  shellIsRootChild?: boolean
  inspectChildProcesses?(
    fresh?: boolean,
    ignoreDetached?: boolean,
    jobMembershipOnly?: boolean,
    afterMs?: number,
    signal?: AbortSignal
  ): ChildProcessVerdictRead
  /** cachedOnly must neither query the process nor schedule inspection. */
  getForegroundProcess(options?: { rawFallback?: boolean; cachedOnly?: boolean }): string | null
  /** Await process-table evidence captured after this confirmation request. */
  confirmForegroundProcess?(context?: {
    decision?: boolean
    onCommandLines?: (lines: readonly string[] | undefined) => void
  }): Promise<string | null>
  /** Proves a fresh post-boundary PTY process tree contains only the shell. */
  confirmShellForeground?(context?: 'idle'): Promise<boolean>
  /** The cached foreground agent with its proven pid, read together so a later lookup cannot pair one's name with another's pid (Windows keeps one; POSIX reads carry it in evidence). */
  foregroundAgent?(): ForegroundAgentIdentity | null
  /** The foreground identity lookup in flight, if any. */
  pendingForegroundRefresh?(): Promise<unknown> | null
  /** Skip stdin command delivery when shell arguments already delivered it. */
  startupCommandDeliveredInShellArgs?: boolean
  /** Replaces the requested startup line when the spawned fallback shell needs its own quoting. */
  startupCommand?: string
  /** Report the actual fallback shell so unsupported readiness markers cannot stall startup. */
  shellPath?: string
  shellCwd?: string
  shellPathEnv?: string
  /** The PTY's foreground process group (tcgetpgrp); absent for ConPTY. */
  readForegroundGroup?: PtyForegroundGroupReader
  /** Async live tcgetpgrp query for Rust-backed POSIX PTYs. */
  readForegroundGroupAsync?: () => Promise<number | null | undefined>
  /** POSIX slave path for reading line discipline; absent for ConPTY. */
  slavePath?: string
  write(data: string): void
  /** Atomic foreground-PGID-fenced write for POSIX terminal query replies. */
  fencedWrite?(expectedFgPgid: number, data: string): void
  /** True once writes can no longer reach the PTY while the child may still be running. */
  isInputClosed?(): boolean
  /** Fires once when input closes for a reason other than child exit. */
  onInputClosed?(cb: (reason: string, error?: unknown) => void): void
  resize(cols: number, rows: number, cell?: PtyCellSize): void
  /** WinPTY scrapes the console and redraws it itself on a resize, so no repaint there is the program's. */
  resizeRedrawsOwnScreen?: true
  /** Omit pause when the handle cannot apply PTY backpressure. */
  pause?(): void
  resume?(): void
  /** Resync ConPTY after frontend clears to prevent stale-row prompt repaint. */
  clear?(): void
  kill(): void
  /** Settles once signals are sent; a rejection means the kernel refused them. */
  forceKill(idleGuard?: PosixIdlePtyGuard): void | Promise<void>
  /** Cover detached descendants via the PTY job; unavailable requires fallback and never proves death. */
  terminateOwnedTree(): JobTerminationOutcome | Promise<JobTerminationOutcome>
  signal(sig: string): void
  onData(cb: (data: string) => void): void
  onExit(cb: (code: number, cause?: TerminalExitCause) => void): void
  /** Release the native PTY handle idempotently, including after child exit. */
  dispose(): void
}
