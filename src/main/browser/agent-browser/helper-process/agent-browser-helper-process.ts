import { execFile, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import { BrowserError } from '../../browser-error'
import {
  parseAgentBrowserJsonOutput,
  UnreadableAgentBrowserReply
} from '../protocol/agent-browser-batch-command'
import { sweepOrphanedAgentBrowserSessions } from '../session-lifecycle/agent-browser-orphan-sweep'
import type { AgentBrowserSession } from '../session-lifecycle/agent-browser-session'
import {
  canSkipAgentBrowserSessionReset,
  waitForAgentBrowserSessionExit
} from '../session-lifecycle/agent-browser-session-reset'
import { resolveAgentBrowserBinary } from './agent-browser-binary'
import { classifyErrorCode } from './agent-browser-command-errors'
import {
  AGENT_BROWSER_EXEC_TIMEOUT_MS,
  type AgentBrowserExecOptions
} from './agent-browser-exec-options'
import {
  createAgentBrowserProcessEnvironment,
  pointAtEmptyAgentBrowserConfig
} from './agent-browser-process-environment'
import { scrubBrowserPasswordText } from '../../../browser-passwords/browser-password-agent-reply-scrub'

const STALE_SESSION_CLOSE_TIMEOUT_MS = 3_000
const CONSECUTIVE_TIMEOUT_LIMIT = 3
const AGENT_BROWSER_EXIT_DRAIN_MS = 500

type AgentBrowserHelperProcessHost = {
  session: (sessionName: string) => AgentBrowserSession | undefined
  retireSession: (sessionName: string) => Promise<void>
  commandError: (
    sessionName: string,
    message: string,
    fallbackCode: string,
    webContentsId?: number
  ) => BrowserError
}

/** Spawns the agent-browser helper and reads its exit, output and timeouts. */
export class AgentBrowserHelperProcess {
  private readonly binary: string
  private readonly env: NodeJS.ProcessEnv
  // Startup spawns await it; agent commands come long after it lands.
  private readonly configReady: Promise<void>
  private readonly ownsSocketDirectory: boolean
  private readonly cancelled = new WeakSet<ChildProcess>()

  constructor(private readonly host: AgentBrowserHelperProcessHost) {
    this.binary = resolveAgentBrowserBinary()
    const userDataPath = app.getPath('userData')
    const processEnvironment = createAgentBrowserProcessEnvironment({
      inheritedEnv: process.env,
      platform: process.platform,
      userDataPath
    })
    this.env = processEnvironment.env
    // A failed write keeps agent-browser's own lookup; a missing file would fail every command.
    this.configReady = pointAtEmptyAgentBrowserConfig(this.env, userDataPath).catch(() => {})
    this.ownsSocketDirectory = processEnvironment.ownsSocketDirectory
  }

  /** Stops running work immediately instead of waiting for its exec timeout. */
  cancel(child: ChildProcess): void {
    this.cancelled.add(child)
    try {
      child.kill()
    } catch {}
  }

  async sweepOrphans(isSessionLive: (sessionName: string) => boolean): Promise<string[]> {
    await this.configReady
    return sweepOrphanedAgentBrowserSessions({
      binaryPath: this.binary,
      env: this.env,
      ownsSocketDirectory: this.ownsSocketDirectory,
      isSessionLive
    })
  }

  waitForSessionExit(sessionName: string): Promise<void> {
    return waitForAgentBrowserSessionExit({
      ownsSocketDirectory: this.ownsSocketDirectory,
      socketDirectory: this.env.AGENT_BROWSER_SOCKET_DIR,
      sessionName
    })
  }

  async closeStaleSession(sessionName: string): Promise<void> {
    if (
      canSkipAgentBrowserSessionReset({
        ownsSocketDirectory: this.ownsSocketDirectory,
        socketDirectory: this.env.AGENT_BROWSER_SOCKET_DIR,
        sessionName
      })
    ) {
      return
    }
    await new Promise<void>((resolve, reject) => {
      let child: ReturnType<typeof execFile> | null = null
      let settled = false

      const finish = (error?: Error): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }

      // Reusing an unverified stale daemon could target an unrelated browser.
      const timeout = setTimeout(() => {
        child?.kill()
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}; retry after agent-browser exits`
          )
        )
      }, STALE_SESSION_CLOSE_TIMEOUT_MS)

      try {
        child = execFile(
          this.binary,
          ['--session', sessionName, 'close'],
          // Hide Windows helper consoles so they cannot take keyboard focus.
          { env: this.env, timeout: STALE_SESSION_CLOSE_TIMEOUT_MS, windowsHide: true },
          (error) =>
            finish(
              error
                ? new BrowserError(
                    'browser_owner_unavailable',
                    `Could not reset stale helper session ${sessionName}: ${error.message}`
                  )
                : undefined
            )
        )
      } catch (error) {
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}: ${errorMessage(error)}`
          )
        )
      }
    })
    await this.waitForSessionExit(sessionName)
  }

  run(sessionName: string, args: string[], execOptions?: AgentBrowserExecOptions): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const session = this.host.session(sessionName)
      let child: ChildProcess | null = null
      let exitDrainTimer: ReturnType<typeof setTimeout> | undefined
      child = execFile(
        this.binary,
        args,
        {
          signal: execOptions?.signal,
          timeout: execOptions?.timeoutMs ?? AGENT_BROWSER_EXEC_TIMEOUT_MS,
          maxBuffer: 50 * 1024 * 1024,
          // Hide Windows helper consoles so they cannot take keyboard focus.
          windowsHide: true,
          env: execOptions?.envOverrides ? { ...this.env, ...execOptions.envOverrides } : this.env
        },
        (error, stdout, stderr) => {
          clearTimeout(exitDrainTimer)
          session?.noteProcessEnded(child)
          if (child && this.cancelled.has(child)) {
            this.cancelled.delete(child)
            reject(
              new BrowserError('browser_tab_closed', 'Tab was closed while command was running')
            )
            return
          }

          if (execOptions?.signal?.aborted) {
            reject(abortSignalReason(execOptions.signal))
            return
          }

          const liveSession = this.host.session(sessionName)

          if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            reject(new UnreadableAgentBrowserReply(error.message))
            return
          }

          if (error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed) {
            // Best-effort probes report their timeout without a strike; the device connection counts one.
            if (
              execOptions?.timeoutError &&
              (!execOptions.connectOnly || execOptions.interceptStep)
            ) {
              reject(execOptions.timeoutError)
              return
            }
            if (liveSession && liveSession.noteTimeout() >= CONSECUTIVE_TIMEOUT_LIMIT) {
              // Repeated timeouts can indicate a stuck daemon; retire it before reuse.
              void this.host.retireSession(sessionName)
            }
            reject(
              execOptions?.timeoutError ??
                new BrowserError('browser_error', 'Browser command timed out')
            )
            return
          }

          liveSession?.noteReply()

          if (error) {
            // Failed helpers can still return a structured error on stdout.
            if (stdout) {
              try {
                const parsed = parseAgentBrowserJsonOutput(stdout, execOptions)
                // A batch exits 1 when any step failed; its reply carries each step's outcome.
                if (parsed.success) {
                  resolve(stdout)
                  return
                }
                if (parsed.error) {
                  const code = classifyErrorCode(parsed.error)
                  // A failed helper's error skips translateResult's scrub; it can quote the page.
                  const message = scrubBrowserPasswordText(parsed.error)
                  reject(this.host.commandError(sessionName, message, code, session?.webContentsId))
                  return
                }
              } catch {}
            }
            const message = stderr || error.message
            const code = classifyErrorCode(message)
            const failure = this.host.commandError(
              sessionName,
              scrubBrowserPasswordText(message),
              code,
              session?.webContentsId
            )
            // Spawn errors never ran the command. An abnormal exit can lose an applied write.
            reject(
              typeof error.code === 'number' || error.signal
                ? new UnreadableAgentBrowserReply(failure)
                : failure
            )
            return
          }

          resolve(stdout)
        }
      )
      // Windows daemons inherit stdio; drain after helper exit, then close pipes to settle execFile (vercel-labs/agent-browser#1407).
      child.once('exit', () => {
        exitDrainTimer = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }, AGENT_BROWSER_EXIT_DRAIN_MS)
      })
      session?.noteProcessStarted(child)
      if (child?.stdin) {
        child.stdin.on('error', () => {})
        // A command that reads stdin, like bare `batch`, would otherwise wait out the exec timeout.
        child.stdin.end(execOptions?.stdinText)
      }
    })
  }
}
