// ptylib sidecar backend behind node-pty's IPty surface: the daemon's spawn,
// physical-owner, and lifecycle code keep one contract regardless of backend.
import { readlinkSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import type * as pty from 'node-pty'
import type { PtyProcess, SidecarPtyBackend } from 'pty-ts/sidecar'

export type PtylibSpawnOptions = {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
  name?: string
}

type DataListener = (data: string) => void
type ExitListener = (event: { exitCode: number; signal?: number }) => void

class ListenerDisposable {
  private readonly disposeFn: () => void
  constructor(disposeFn: () => void) {
    this.disposeFn = disposeFn
  }
  dispose(): void {
    this.disposeFn()
  }
}

/** IPty-shaped wrapper over one ptylib sidecar session. */
export class PtylibSidecarIPty {
  readonly pid: number
  readonly cols: number
  readonly rows: number
  readonly process: string
  ptsName?: string
  private readonly proc: PtyProcess
  private dataListeners = new Set<DataListener>()
  private exitListeners = new Set<ExitListener>()
  private paused = false
  private pausedData: string[] = []
  private exited = false

  private constructor(proc: PtyProcess, opts: PtylibSpawnOptions, ptsName?: string) {
    this.proc = proc
    this.pid = proc.pid
    this.cols = opts.cols
    this.rows = opts.rows
    this.process = opts.file
    this.ptsName = ptsName
  }

  static async spawn(
    backend: SidecarPtyBackend,
    opts: PtylibSpawnOptions
  ): Promise<PtylibSidecarIPty> {
    const proc = await backend.spawn({
      shell: opts.file,
      args: opts.args,
      cwd: opts.cwd,
      cols: opts.cols,
      rows: opts.rows,
      env: opts.env
    })
    const adapter = new PtylibSidecarIPty(proc, opts)
    adapter.wireEvents()
    // node-pty exposes the slave path; foreground-group tracking keys off it.
    adapter.ptsName = (await readChildPtsName(proc.pid)) ?? adapter.ptsName
    return adapter
  }

  private wireEvents(): void {
    this.proc.onData((data) => {
      if (this.paused) {
        this.pausedData.push(data)
        return
      }
      for (const listener of this.dataListeners) listener(data)
    })
    this.proc.onExit(({ exitCode, signal }) => {
      this.exited = true
      for (const listener of this.exitListeners) {
        listener({ exitCode, ...(signal !== null ? { signal } : {}) })
      }
    })
  }

  onData(listener: DataListener): pty.IDisposable {
    this.dataListeners.add(listener)
    return new ListenerDisposable(() => this.dataListeners.delete(listener))
  }

  onExit(listener: ExitListener): pty.IDisposable {
    this.exitListeners.add(listener)
    return new ListenerDisposable(() => this.exitListeners.delete(listener))
  }

  write(data: string): void {
    if (!this.exited) this.proc.write(data)
  }

  resize(cols: number, rows: number): void {
    if (!this.exited) this.proc.resize(cols, rows)
  }

  kill(signal?: string): void {
    // node-pty kills the shell itself; group semantics live in the physical owner.
    this.proc.kill(signal)
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    const buffered = this.pausedData
    this.pausedData = []
    for (const data of buffered) {
      for (const listener of this.dataListeners) listener(data)
    }
  }

  clear(): void {
    // node-pty's clear resets its in-process scrollback parser; ptylib keeps none.
  }

  destroy(): void {
    this.kill()
  }
}

/** Linux: the slave pts is the shell child's own tty, visible in its fd table. */
async function readChildPtsName(pid: number): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined
  try {
    const fds = await readdir(`/proc/${pid}/fd`)
    for (const fd of fds) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${fd}`)
        if (target.startsWith('/dev/pts/')) return target
      } catch {
        // fds churn under the reader; the next one may still resolve.
      }
    }
  } catch {
    // Process exited before the read or /proc restricted; tracking degrades.
  }
  return undefined
}
