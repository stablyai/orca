import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { forkProcess } from '@orca/process-host/fork-process'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import type {
  HelperPing,
  HelperPong,
  WorkerThreadChildRequest,
  WorkerThreadServerEvent
} from './worker-thread-child-process-protocol'
import { applyGitEnvRecipe } from '../git/command-runner/git-environment/git-process-env'

/** A helper that never answers would leave every launch on the caller's thread. */
const BOOT_DEADLINE_MS = 10_000
const PING_INTERVAL_MS = 5_000
const MISSED_PINGS_BEFORE_STALLED = 2
const MISSED_PINGS_BEFORE_LAUNCH_KILL = 6
const MISSED_PINGS_BEFORE_KILL = 7
const DISCONNECT_GRACE_MS = 1_000

/** The helper cannot see later changes to this process's environment, so each launch carries its own. */
function withExplicitEnv(request: WorkerThreadChildRequest): WorkerThreadChildRequest {
  if (request.type !== 'spawn') {
    return request
  }
  const { env, gitEnvRecipe, ...spec } = request.spec
  return {
    ...request,
    spec: {
      ...spec,
      env: env ? { ...env } : gitEnvRecipe ? applyGitEnvRecipe(gitEnvRecipe) : { ...process.env }
    }
  }
}

function helperEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  if (process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return env
}

/** Bun's IPC channel and stdio streams have no `unref`. */
function unrefHandle(handle: object | null | undefined): void {
  if (handle && 'unref' in handle && typeof handle.unref === 'function') {
    handle.unref()
  }
}

/** Between fork and exec a child still shows the helper's own command line. */
async function killLaunchBeforeExec(helperPid: number): Promise<void> {
  const [children, helperCommand] = await Promise.all([
    readFile(`/proc/${helperPid}/task/${helperPid}/children`, 'utf8'),
    readFile(`/proc/${helperPid}/cmdline`, 'utf8')
  ])
  for (const pid of children.split(' ').filter(Boolean)) {
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => null)
    if (command === helperCommand) {
      process.kill(Number(pid), 'SIGKILL')
    }
  }
}

/** Runs the child-process worker entry in a small process: a fork copies the caller's page tables, so it must not come from the server. */
export class ChildProcessHelperTransport extends EventEmitter implements WorkerRequestTransport {
  private readonly helper: ReturnType<typeof forkProcess>
  private readonly exited = Promise.withResolvers<number>()
  private answered = false
  private exitCode: number | null = null
  private disconnected = false
  private ended = false
  private readonly unconfirmedLaunches = new Set<number>()
  private pingTimer: ReturnType<typeof setTimeout> | null = null
  private missedPings = 0
  private blocked = false

  constructor(entryPath: string, onLost: (answered: boolean) => void) {
    super()
    // Same cwd and process group as the caller, so children inherit what a direct launch would give them.
    const helper = forkProcess({
      modulePath: entryPath,
      args: [],
      execArgv: 'bun' in process.versions ? [] : ['--max-semi-space-size=1'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: helperEnv()
    })
    this.helper = helper
    const bootTimer = setTimeout(() => helper.kill('SIGKILL'), BOOT_DEADLINE_MS)
    bootTimer.unref()
    const end = (code: number): void => {
      if (this.ended) {
        return
      }
      this.ended = true
      clearTimeout(bootTimer)
      this.stopPinging()
      // A folder that hangs on entry says nothing about whether the next helper will work.
      if (!this.blocked) {
        onLost(this.answered)
      }
      this.exited.resolve(code)
      this.emit('exit', code)
    }
    // 'exit' can precede the last messages; the host must read a reported pid before it hears of the loss.
    const endOnceDrained = (): void => {
      if (this.exitCode !== null && this.disconnected) {
        end(this.exitCode)
      }
    }
    helper.on('message', (event: WorkerThreadServerEvent | HelperPong) => {
      this.answered = true
      clearTimeout(bootTimer)
      this.missedPings = 0
      if (event === 'helper-pong') {
        return
      }
      if ('id' in event) {
        this.unconfirmedLaunches.delete(event.id)
        if (this.unconfirmedLaunches.size === 0) {
          this.stopPinging()
        }
      }
      this.emit('message', event)
    })
    helper.on('error', (error) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', error)
      }
      if (helper.pid === undefined) {
        end(1)
      }
    })
    helper.once('disconnect', () => {
      this.disconnected = true
      endOnceDrained()
    })
    helper.once('exit', (code) => {
      this.exitCode = code ?? 1
      endOnceDrained()
      // A child stuck before exec holds a copy of the channel, which then never closes by itself.
      setTimeout(() => helper.connected && helper.disconnect(), DISCONNECT_GRACE_MS).unref()
    })
    helper.stderr?.on('data', (chunk: Buffer) =>
      console.error('[child-process-helper]', String(chunk).trimEnd())
    )
  }

  /** True once a launch has blocked the helper (a dead network folder does); new launches need another one. */
  get stalled(): boolean {
    return this.blocked
  }

  private stopPinging(): void {
    if (this.pingTimer) {
      clearTimeout(this.pingTimer)
      this.pingTimer = null
    }
  }

  // Only a launch can block the helper, so an idle one is never woken.
  private pingWhileLaunching(): void {
    this.pingTimer ??= setTimeout(() => {
      this.pingTimer = null
      if (this.missedPings >= MISSED_PINGS_BEFORE_KILL) {
        console.warn('[child-process-helper] still blocked by a launch; ending it')
        this.helper.kill('SIGKILL')
        return
      }
      if (this.missedPings === MISSED_PINGS_BEFORE_LAUNCH_KILL && this.helper.pid !== undefined) {
        // Ending only the helper would let the launch run later, after its caller was told it never started.
        void killLaunchBeforeExec(this.helper.pid).catch(() => {})
      }
      if (this.missedPings >= MISSED_PINGS_BEFORE_STALLED && !this.blocked) {
        this.blocked = true
        console.warn('[child-process-helper] blocked by a launch; new launches use another helper')
      }
      this.missedPings++
      this.helper.send('helper-ping' satisfies HelperPing, () => {})
      this.pingWhileLaunching()
    }, PING_INTERVAL_MS)
    this.pingTimer.unref()
  }

  postMessage(request: WorkerThreadChildRequest): void {
    if (request.type === 'spawn' || request.type === 'spawn-provider-owner') {
      if (this.unconfirmedLaunches.size === 0) {
        this.missedPings = 0
      }
      this.unconfirmedLaunches.add(request.id)
      this.pingWhileLaunching()
    }
    // A lost helper is reported by its exit, so a failed send needs no second report.
    this.helper.send(withExplicitEnv(request), () => {})
  }

  unref(): void {
    this.helper.unref()
    unrefHandle(this.helper.channel)
    unrefHandle(this.helper.stderr)
  }

  terminate(): Promise<number> {
    this.helper.kill('SIGKILL')
    return this.exited.promise
  }
}
