import { execFile, type ChildProcess } from 'node:child_process'
import { BrowserError } from '../../browser-error'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import { classifyErrorCode } from './agent-browser-command-errors'
import {
  parseAgentBrowserJsonOutput,
  UnreadableAgentBrowserReply
} from '../protocol/agent-browser-batch-command'
import { AgentBrowserBridgeExecution } from './agent-browser-bridge-execution'
import {
  AGENT_BROWSER_EXEC_TIMEOUT_MS,
  type AgentBrowserExecOptions
} from './agent-browser-exec-options'
import { scrubBrowserPasswordText } from '../../../browser-passwords/browser-password-agent-reply-scrub'

export abstract class AgentBrowserBridgeRawProcess extends AgentBrowserBridgeExecution {
  protected abstract destroySession(
    sessionName: string,
    options?: { closeTimeoutMs?: number }
  ): Promise<void>

  protected runAgentBrowserRaw(
    sessionName: string,
    args: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const session = this.sessions.get(sessionName)
      let child: ChildProcess | null = null
      let exitDrainTimer: ReturnType<typeof setTimeout> | undefined
      child = execFile(
        this.agentBrowserBin,
        args,
        {
          signal: execOptions?.signal,
          timeout: execOptions?.timeoutMs ?? AGENT_BROWSER_EXEC_TIMEOUT_MS,
          maxBuffer: 50 * 1024 * 1024,
          // Hide Windows helper consoles so they cannot take keyboard focus.
          windowsHide: true,
          env: execOptions?.envOverrides
            ? { ...this.agentBrowserEnv, ...execOptions.envOverrides }
            : this.agentBrowserEnv
        },
        (error, stdout, stderr) => {
          clearTimeout(exitDrainTimer)
          if (session && session.activeProcess === child) {
            session.activeProcess = null
          }
          if (child && this.cancelledProcesses.has(child)) {
            this.cancelledProcesses.delete(child)
            reject(
              new BrowserError('browser_tab_closed', 'Tab was closed while command was running')
            )
            return
          }

          if (execOptions?.signal?.aborted) {
            reject(abortSignalReason(execOptions.signal))
            return
          }

          const liveSession = this.sessions.get(sessionName)

          if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            reject(new UnreadableAgentBrowserReply(error.message))
            return
          }

          if (error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed) {
            if (execOptions?.timeoutError && !execOptions.connectOnly) {
              reject(execOptions.timeoutError)
              return
            }
            if (liveSession) {
              liveSession.consecutiveTimeouts++
              if (liveSession.consecutiveTimeouts >= CONSECUTIVE_TIMEOUT_LIMIT) {
                // Repeated timeouts can indicate a stuck daemon; retire it before reuse.
                this.destroySession(sessionName)
              }
            }
            reject(
              execOptions?.timeoutError ??
                new BrowserError('browser_error', 'Browser command timed out')
            )
            return
          }

          if (liveSession) {
            liveSession.consecutiveTimeouts = 0
          }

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
                  reject(
                    this.createCommandError(sessionName, message, code, session?.webContentsId)
                  )
                  return
                }
              } catch {}
            }
            const message = stderr || error.message
            const code = classifyErrorCode(message)
            const failure = this.createCommandError(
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
      if (session) {
        session.activeProcess = child
      }
      if (child?.stdin) {
        child.stdin.on('error', () => {})
        // A command that reads stdin, like bare `batch`, would otherwise wait out the exec timeout.
        child.stdin.end(execOptions?.stdinText)
      }
    })
  }
}

export const CONSECUTIVE_TIMEOUT_LIMIT = 3

export const AGENT_BROWSER_EXIT_DRAIN_MS = 500
