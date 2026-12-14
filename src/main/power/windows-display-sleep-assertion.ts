import type { Writable } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

// Keep the unsigned flags, pipe wait and reset on one thread, even on Windows PowerShell 5.1.
const HOLD_DISPLAY = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Orca -Name KeepAwake -MemberDefinition '
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  private static extern uint SetThreadExecutionState(uint flags);

  public static void Hold() {
    if (SetThreadExecutionState(0x80000003) == 0) throw new System.InvalidOperationException();
    try { System.Console.In.ReadToEnd(); }
    finally { SetThreadExecutionState(0x80000000); }
  }'
[Orca.KeepAwake]::Hold()
`

type AssertionChild = NodeJS.EventEmitter & {
  stdin: Writable | null
  kill(): boolean
}

type WindowsDisplaySleepAssertionOptions = {
  logger: Pick<Console, 'warn'>
  platform?: NodeJS.Platform
  shouldRetry: () => boolean
  spawn?: (spec: ProcessSpec) => AssertionChild
}

export class WindowsDisplaySleepAssertion {
  private release: (() => void) | null = null
  private retryTimer?: ReturnType<typeof setTimeout>
  private failures = 0

  constructor(private readonly options: WindowsDisplaySleepAssertionOptions) {}

  start(reason: string): void {
    const platform = this.options.platform ?? process.platform
    if (platform !== 'win32' || this.release || this.retryTimer) {
      return
    }
    const spawn = this.options.spawn ?? spawnProcess
    let child: AssertionChild
    try {
      child = spawn({
        program: windowsPowerShellPath(),
        args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', HOLD_DISPLAY],
        stdio: ['pipe', 'ignore', 'ignore']
      })
    } catch (error) {
      this.failed(reason, error)
      return
    }

    let killTimer: ReturnType<typeof setTimeout> | undefined
    const kill = (): void => {
      try {
        child.kill()
      } catch (error) {
        this.options.logger.warn('[agent-awake] Windows assertion stop failed', error)
      }
    }
    const release = (): void => {
      // EOF also releases the assertion if Orca crashes without running stop().
      if (!child.stdin) {
        kill()
        return
      }
      killTimer = setTimeout(kill, 1_000)
      killTimer.unref?.()
      try {
        child.stdin.end()
      } catch {
        clearTimeout(killTimer)
        kill()
      }
    }
    this.release = release
    const onError = (error: Error): void => {
      if (this.release === release) {
        this.release = null
        release()
        this.failed(reason, error)
      }
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      clearTimeout(killTimer)
      if (this.release === release) {
        this.release = null
        child.stdin?.destroy()
        this.failed(reason, { code, signal })
      }
    }
    child.on('error', onError)
    child.stdin?.on('error', onError)
    child.once('exit', onExit)
    // A failed spawn can skip exit, and pipe errors can arrive after an intentional stop.
    child.once('close', (code, signal) => {
      onExit(code, signal)
      child.off('error', onError)
      child.stdin?.off('error', onError)
      child.off('exit', onExit)
    })
  }

  stop(_reason: string): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.failures = 0
    const release = this.release
    this.release = null
    release?.()
  }

  dispose(): void {
    this.stop('dispose')
  }

  private failed(reason: string, error: unknown): void {
    this.options.logger.warn('[agent-awake] Windows display assertion failed', {
      reason,
      error
    })
    const delay = 30_000 * Math.min(2 ** this.failures, 16)
    this.failures += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (this.options.shouldRetry()) {
        this.start(reason)
      }
    }, delay)
    this.retryTimer.unref?.()
  }
}
