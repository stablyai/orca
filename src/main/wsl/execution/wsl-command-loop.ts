/** Reuse one wsl.exe for sequential stdin-free probes (~180ms startup each on win-lowspec). Isolate each sh command in its own session with /dev/null stdin; base64-frame output/status with per-loop markers. */
import { randomUUID } from 'node:crypto'
import { Duplex, PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'

// setsid preserves per-command process-group isolation. Fresh output files keep background writers attached to old inodes, never the next command.
export const WSL_COMMAND_LOOP_SCRIPT = [
  'm="$1"',
  'd=$(mktemp -d "${TMPDIR:-/tmp}/orca-wsl-exec.XXXXXX") || exit 97',
  'trap \'rm -rf "$d"\' EXIT',
  "trap 'exit 129' HUP INT TERM",
  '[ "$(printf eA== | base64 -d 2>/dev/null)" = x ] || exit 98',
  'if command -v setsid >/dev/null 2>&1; then s=setsid; else s=; fi',
  'printf \'%s R\\n\' "$m"',
  'while IFS= read -r l; do',
  '  c=$(printf %s "$l" | base64 -d) || exit 99',
  '  $s sh -c "$c" </dev/null >"$d/o" 2>"$d/e"',
  '  r=$?',
  '  printf \'%s O\\n\' "$m"; base64 <"$d/o"',
  '  printf \'%s E\\n\' "$m"; base64 <"$d/e"',
  '  printf \'%s X %s\\n\' "$m" "$r"',
  '  rm -f "$d/o" "$d/e"',
  'done'
].join('\n')

export const WSL_COMMAND_LOOP_ARGV0 = 'orca-wsl-exec-loop'

/** The script's own exits for a guest without mktemp (97) or base64 (98): no loop will ever run there. */
export const WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS: readonly number[] = [97, 98]

const BASE64_LINE = /^[A-Za-z0-9+/=]*$/u

type PendingCommand = {
  channel: Duplex
  stderr: PassThrough
  stdout: string[]
  errors: string[]
  section: 'none' | 'out' | 'err'
  settled: boolean
}

export type WslCommandLoop = {
  /** Resolves once the guest loop answered its self-test; rejects if it never can. */
  readonly ready: Promise<void>
  readonly busy: boolean
  readonly alive: boolean
  /** Past its self-test and its wsl.exe not yet exited: its unasked exit notes a stop from here. */
  readonly witnessesRunning: boolean
  run(command: string): RemoteCommandChannel
  /** Ends the loop at its next read; a running command finishes first. */
  end(): void
  kill(): void
  onIdle(listener: () => void): void
  /**
   * The loop's wsl.exe ended though nothing asked it to (no end() or kill(), no spawn error), and
   * not by the script's own exits (a guest without the tools, a bad frame): the distro may have
   * stopped under it, e.g. `wsl --terminate`. Runs before any caller learns the loop is gone.
   */
  onUnrequestedExit(listener: () => void): void
}

// The loop script's own exits: a guest without mktemp/base64, or a command line it could not decode.
const WSL_COMMAND_LOOP_SCRIPT_EXITS: readonly number[] = [
  ...WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS,
  99
]

export function wslCommandLoopMarker(): string {
  return `__ORCA_WSL_EXEC_${randomUUID().replaceAll('-', '')}__`
}

export function startWslCommandLoop(
  child: ChildProcessWithoutNullStreams,
  marker: string
): WslCommandLoop {
  return new WslCommandLoopHandle(child, marker)
}

class WslCommandLoopHandle implements WslCommandLoop {
  readonly ready: Promise<void>
  private readonly child: ChildProcessWithoutNullStreams
  private readonly marker: string
  private pending: PendingCommand | null = null
  private _alive = true
  private buffered = ''
  private idleListener: () => void = () => {}
  private unrequestedExitListener: () => void = () => {}
  private stopRequested = false
  private markReady: () => void = () => {}
  private failReady: (error: Error) => void = () => {}
  private isReady = false
  private exitNoted = false

  constructor(child: ChildProcessWithoutNullStreams, marker: string) {
    this.child = child
    this.marker = marker
    this.ready = new Promise<void>((resolve, reject) => {
      this.markReady = resolve
      this.failReady = reject
    })
    // Suppress unhandled readiness rejection when callers do not await it.
    this.ready.catch(() => {})

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.buffered += chunk
      let newline = this.buffered.indexOf('\n')
      while (newline >= 0) {
        this.onLine(this.buffered.slice(0, newline).replace(/\r$/u, ''))
        this.buffered = this.buffered.slice(newline + 1)
        newline = this.buffered.indexOf('\n')
      }
    })
    // Drain loop-owned stderr so it cannot block wsl.exe; it belongs to no command.
    child.stderr.resume()
    const ignore = (): void => {}
    child.stdin.on('error', ignore)
    child.stdout.on('error', ignore)
    child.stderr.on('error', ignore)
    child.on('error', (error) => {
      // A wsl.exe that failed to start (or a kill that failed) is no sign the distro stopped.
      this.stopRequested = true
      this._alive = false
      this.fail(error.message)
    })
    child.on('exit', (code) => {
      this.noteExit(code)
    })
    child.on('close', (code, signal) => {
      this._alive = false
      try {
        // A child that emitted no 'exit' (a spawn failure) is noted here, once.
        this.noteExit(code)
      } finally {
        // A throwing listener must not leave readiness pending or a running command unsettled.
        if (!this.isReady) {
          this.failReady(
            // loopExitCode lets the pool tell a guest without the tools (97/98) from a transient exit.
            Object.assign(
              new Error(`The WSL command loop exited (${code ?? signal ?? 'unknown'})`),
              {
                loopExitCode: code
              }
            )
          )
        }
        // A command cut off by the loop's exit reads like a killed wsl.exe child.
        this.settle(null, signal ?? 'SIGTERM')
      }
    })
  }

  get busy(): boolean {
    return this.pending !== null
  }

  get alive(): boolean {
    return this._alive
  }

  get witnessesRunning(): boolean {
    // One told to end proves nothing: a hung one can outlive its kill.
    return this.isReady && this._alive && !this.exitNoted && !this.stopRequested
  }

  run(command: string): RemoteCommandChannel {
    if (this.pending || !this._alive || !this.isReady) {
      throw new Error('The WSL command loop is not idle')
    }
    const stderr = new PassThrough()
    const channel = new Duplex({
      emitClose: false,
      read() {},
      write: refuseStdin
    })
    const entry: PendingCommand = {
      channel,
      stderr,
      stdout: [],
      errors: [],
      section: 'none',
      settled: false
    }
    this.pending = entry
    const commandChannel: RemoteCommandChannel = Object.assign(channel, {
      stdin: new Writable({ write: refuseStdin }),
      stderr,
      reusedShell: true as const,
      close: () => {
        // The command runs inside the loop, so stopping it means stopping the loop.
        if (!entry.settled) {
          this.kill()
        }
      }
    })
    this.child.stdin.write(`${Buffer.from(command, 'utf8').toString('base64')}\n`)
    return commandChannel
  }

  end(): void {
    if (!this.exited()) {
      this.stopRequested = true
    }
    if (this._alive) {
      this.child.stdin.end()
    }
  }

  readonly kill = (): void => {
    if (!this.exited()) {
      this.stopRequested = true
      this.child.kill()
    }
  }

  onIdle(listener: () => void): void {
    this.idleListener = listener
  }

  onUnrequestedExit(listener: () => void): void {
    this.unrequestedExitListener = listener
  }

  // Why only while it runs: a kill or end landing after wsl.exe died but before 'close' (a timeout,
  // the idle timer, an abort) must not pass a terminate off as a stop this loop asked for.
  private exited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  // Why at 'exit', not 'close': 'close' waits for the pipes to drain, and a second command on a
  // busy dying loop meanwhile starts a new loop before a fenced transport heard the stop.
  private noteExit(code: number | null): void {
    if (this.exitNoted) {
      return
    }
    this.exitNoted = true
    if (!this.stopRequested && !(code !== null && WSL_COMMAND_LOOP_SCRIPT_EXITS.includes(code))) {
      this.unrequestedExitListener()
    }
  }

  private settle(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
    const command = this.pending
    if (!command || command.settled) {
      return
    }
    command.settled = true
    this.pending = null
    if (error) {
      command.channel.destroy(error)
    } else {
      const out = Buffer.from(command.stdout.join(''), 'base64')
      if (out.length > 0) {
        command.channel.push(out)
      }
      command.channel.push(null)
      const err = Buffer.from(command.errors.join(''), 'base64')
      command.stderr.end(err.length > 0 ? err : undefined)
    }
    command.channel.emit('exit', code, signal)
    // Emit close after streams drain, matching a direct wsl.exe child.
    setImmediate(() => command.channel.emit('close', code, signal))
    if (this._alive && !error) {
      this.idleListener()
    }
  }

  private fail(reason: string): void {
    if (!this.isReady) {
      this.failReady(new Error(reason))
    }
    this.settle(null, null, new Error(reason))
    if (this._alive) {
      this.kill()
    }
  }

  private onLine(line: string): void {
    if (line.startsWith(`${this.marker} `)) {
      const control = line.slice(this.marker.length + 1)
      if (control === 'R' && !this.isReady) {
        this.isReady = true
        this.markReady()
      } else if (control === 'O' && this.pending) {
        this.pending.section = 'out'
      } else if (control === 'E' && this.pending) {
        this.pending.section = 'err'
      } else if (control.startsWith('X ') && this.pending) {
        const code = Number.parseInt(control.slice(2), 10)
        this.settle(Number.isSafeInteger(code) ? code : null, null)
      } else {
        this.fail('The WSL command loop sent an unexpected frame')
      }
      return
    }
    if (!this.pending || this.pending.section === 'none') {
      // Ignore unframed stray guest output.
      return
    }
    if (!BASE64_LINE.test(line)) {
      this.fail('The WSL command loop sent a malformed frame')
      return
    }
    ;(this.pending.section === 'out' ? this.pending.stdout : this.pending.errors).push(line)
  }
}

function refuseStdin(_chunk: unknown, _encoding: unknown, done: (error?: Error) => void): void {
  done(new Error('This WSL command runs with stdin closed'))
}
